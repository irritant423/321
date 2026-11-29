const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const app = require('../server/app');

test('защищённый маршрут без токена возвращает 401', async () => {
  const res = await request(app).get('/api/clients');
  assert.equal(res.status, 401);
});
test('регистрация проверяет длину пароля', async () => {
  const res = await request(app).post('/api/auth/register').send({name:'Test',email:'test@example.com',password:'123'});
  assert.equal(res.status, 400);
  assert.match(res.body.error, /8 символов/);
});
test('регистрация создаёт пользователя и выдаёт токен', async () => {
  const unique = `student${Date.now()}@example.com`;
  const res = await request(app).post('/api/auth/register').send({name:'Тестовый пользователь',email:unique,password:'strongpass123'});
  assert.equal(res.status, 201);
  assert.ok(res.body.token);
  assert.equal(res.body.user.role, 'admin');
});