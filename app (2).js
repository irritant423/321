const express = require('express');
const path = require('node:path');
const db = require('./db');
const { sign, auth, adminOnly, hash, compare } = require('./auth');
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const emailOk = v => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
app.post('/api/auth/register', async (req,res) => {
  const {name,email,password} = req.body || {};
  if (!name?.trim() || !emailOk(email) || typeof password !== 'string' || password.length < 8)
    return res.status(400).json({error:'Укажите имя, корректную почту и пароль от 8 символов'});
  try {
    const role = db.prepare('SELECT COUNT(*) n FROM users').get().n === 0 ? 'admin' : 'manager';
    const result = db.prepare('INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)')
      .run(name.trim(), email.toLowerCase(), await hash(password));
    const user = db.prepare('SELECT id,name,email,role FROM users WHERE id=?').get(result.lastInsertRowid);
    res.status(201).json({token:sign(user),user});
  } catch { res.status(409).json({error:'Пользователь с такой почтой уже существует'}); }
});
app.post('/api/auth/login', async (req,res) => {
  const {email,password} = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(String(email||'').toLowerCase());
  if (!user || !(await compare(String(password||''), user.password_hash)))
    return res.status(401).json({error:'Неверная почта или пароль'});
  res.json({token:sign(user),user:{id:user.id,name:user.name,email:user.email,role:user.role}});
});
app.get('/api/me', auth, (req,res) => res.json(req.user));

app.get('/api/clients', auth, (req,res) => {
  const q = `%${String(req.query.q||'').trim()}%`;
  res.json(db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM deals d WHERE d.client_id=c.id) deal_count
    FROM clients c WHERE c.name LIKE ? OR c.company LIKE ? OR c.email LIKE ? ORDER BY c.id DESC`).all(q,q,q));
});
app.post('/api/clients', auth, (req,res) => {
  const {name,company='',email='',phone=''} = req.body || {};
  if (!name?.trim()) return res.status(400).json({error:'Имя клиента обязательно'});
  if (email && !emailOk(email)) return res.status(400).json({error:'Некорректный email'});
  const r = db.prepare('INSERT INTO clients(name,company,email,phone) VALUES(?,?,?,?)')
    .run(name.trim(),company,email,phone);
  res.status(201).json(db.prepare('SELECT * FROM clients WHERE id=?').get(r.lastInsertRowid));
});
app.put('/api/clients/:id', auth, (req,res) => {
  const {name,company='',email='',phone=''} = req.body || {};
  if (!name?.trim() || (email && !emailOk(email))) return res.status(400).json({error:'Проверьте имя и email'});
  const r = db.prepare('UPDATE clients SET name=?,company=?,email=?,phone=? WHERE id=?')
    .run(name.trim(),company,email,phone,req.params.id);
  if (!r.changes) return res.status(404).json({error:'Клиент не найден'});
  res.json(db.prepare('SELECT * FROM clients WHERE id=?').get(req.params.id));
});
app.delete('/api/clients/:id', auth, (req,res) => {
  const r = db.prepare('DELETE FROM clients WHERE id=?').run(req.params.id);
  if (!r.changes) return res.status(404).json({error:'Клиент не найден'});
  res.status(204).end();
});

app.get('/api/deals', auth, (req,res) => {
  const status = String(req.query.status||'');
  const q = `%${String(req.query.q||'').trim()}%`;
  res.json(db.prepare(`SELECT d.*,c.name client_name,u.name owner_name FROM deals d
    JOIN clients c ON c.id=d.client_id LEFT JOIN users u ON u.id=d.owner_id
    WHERE (?='' OR d.status=?) AND (d.title LIKE ? OR c.name LIKE ?) ORDER BY d.id DESC`)
    .all(status,status,q,q));
});
app.post('/api/deals', auth, (req,res) => {
  const {title,client_id,amount=0,status='Новая'} = req.body || {};
  const allowed = ['Новая','В работе','Согласование','Успешно','Закрыта'];
  if (!title?.trim() || !Number.isFinite(Number(amount)) || Number(amount)<0 || !allowed.includes(status))
    return res.status(400).json({error:'Проверьте название, сумму и статус сделки'});
  if (!db.prepare('SELECT id FROM clients WHERE id=?').get(client_id))
    return res.status(400).json({error:'Выбранный клиент не найден'});
  const r = db.prepare('INSERT INTO deals(title,client_id,amount,status,owner_id) VALUES(?,?,?,?,?)')
    .run(title.trim(),Number(client_id),Number(amount),status,req.user.id);
  res.status(201).json(db.prepare('SELECT * FROM deals WHERE id=?').get(r.lastInsertRowid));
});
app.patch('/api/deals/:id/status', auth, (req,res) => {
  const allowed = ['Новая','В работе','Согласование','Успешно','Закрыта'];
  if (!allowed.includes(req.body?.status)) return res.status(400).json({error:'Неизвестный статус'});
  const r = db.prepare('UPDATE deals SET status=? WHERE id=?').run(req.body.status,req.params.id);
  if (!r.changes) return res.status(404).json({error:'Сделка не найдена'});
  res.json(db.prepare('SELECT * FROM deals WHERE id=?').get(req.params.id));
});
app.get('/api/dashboard', auth, (req,res) => {
  const totals = db.prepare('SELECT status,COUNT(*) count,COALESCE(SUM(amount),0) amount FROM deals GROUP BY status').all();
  const clients = db.prepare('SELECT COUNT(*) count FROM clients').get().count;
  const totalAmount = db.prepare('SELECT COALESCE(SUM(amount),0) amount FROM deals').get().amount;
  res.json({clients,totalAmount,byStatus:totals});
});
app.get('/api/clients/:id/notes', auth, (req,res) =>
  res.json(db.prepare('SELECT n.*,u.name user_name FROM notes n LEFT JOIN users u ON u.id=n.user_id WHERE client_id=? ORDER BY n.id DESC').all(req.params.id)));
app.post('/api/clients/:id/notes', auth, (req,res) => {
  const body = String(req.body?.body||'').trim();
  if (!body) return res.status(400).json({error:'Текст заметки не должен быть пустым'});
  const r = db.prepare('INSERT INTO notes(client_id,user_id,body) VALUES(?,?,?)').run(req.params.id,req.user.id,body);
  res.status(201).json(db.prepare('SELECT * FROM notes WHERE id=?').get(r.lastInsertRowid));
});
app.get('/api/users', auth, adminOnly, (req,res) =>
  res.json(db.prepare('SELECT id,name,email,role,created_at FROM users ORDER BY id').all()));
app.use('/api', (req,res) => res.status(404).json({error:'API-маршрут не найден'}));
module.exports = app;