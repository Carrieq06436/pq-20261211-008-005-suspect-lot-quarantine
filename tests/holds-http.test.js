import assert from 'node:assert/strict';
import test from 'node:test';
import {proposal, reserved, serve} from './support.js';

test('封存、改签、解封与判废通过 HTTP 办理并返回结构化回执与读模型', async t => {
  const app = await serve(t);
  const orderId = reserved(app);
  const seal = await app.post('seal', {lotId: 'B-21', reason: '厚度标签疑似错标'}, 'seal_http1');
  assert.equal(seal.status, 201);
  assert.deepEqual((await seal.json()).lotId, 'B-21');
  const blocked = await (await app.get('/api/orders/' + orderId)).json();
  assert.equal(blocked.lot.status, 'sealed');
  assert.ok(blocked.actions.includes('relot'));
  assert.equal(blocked.start.code, 'lot_sealed');
  const start = await app.post('start', {orderId, operator: '甲'}, 'start_blocked');
  assert.equal(start.status, 409);
  assert.equal((await start.json()).error, 'lot_sealed');

  const relot = await app.post('relot', {orderId, lotId: 'B-22'}, 'relot_http1');
  assert.equal(relot.status, 201);
  const moved = await (await app.get('/api/orders/' + orderId)).json();
  assert.equal(moved.attempt.material.lotId, 'B-22');
  const stockAfterRelot = (await (await app.get('/api/stock')).json()).lots.find(lot => lot.id === 'B-21');
  assert.equal(stockAfterRelot.frozen, 18);
  assert.equal(stockAfterRelot.available, 0);

  const release = await app.post('release', {lotId: 'B-21', note: '复检合格'}, 'release_http1');
  assert.equal(release.status, 201);
  const active = (await (await app.get('/api/stock')).json()).lots.find(lot => lot.id === 'B-21');
  assert.equal(active.status, 'active');
  assert.equal(active.available, 18);
});

test('判废 HTTP 流程隔离剩余实物、解除预留并保留历史耗用', async t => {
  const app = await serve(t);
  const reservedOrder = reserved(app);
  const runningOrder = reserved(app, {title: '在途外壳'});
  app.next('start', {orderId: runningOrder, operator: '加工岗'});
  app.next('conclude', {orderId: runningOrder, outcome: 'made'});
  app.next('inspect', {orderId: runningOrder, inspector: '检验岗', criteria: {尺寸: true, 边缘: true}});
  const seal = await app.post('seal', {lotId: 'B-21', reason: '阻燃等级存疑'}, 'seal_http2');
  assert.equal(seal.status, 201);
  const scrap = await app.post('scrap', {lotId: 'B-21', note: '确认错标'}, 'scrap_http1');
  assert.equal(scrap.status, 201);
  const lot = (await (await app.get('/api/stock')).json()).lots.find(item => item.id === 'B-21');
  assert.equal(lot.status, 'scrapped');
  assert.equal(lot.available, 0);
  assert.equal(lot.scrapped.remaining, 10);
  const draft = await (await app.get('/api/orders/' + reservedOrder)).json();
  assert.equal(draft.phase, 'draft');
  const invalid = await (await app.get('/api/orders/' + runningOrder)).json();
  assert.equal(invalid.phase, 'failed');
  assert.equal(invalid.attempt.status, 'invalid');
  assert.equal(invalid.attempt.inspection.passed, true);
  const report = await (await app.get('/api/orders/' + runningOrder + '/trace')).json();
  assert.ok(report.events.some(event => event.kind === 'lot_scrapped'));
  const csv = await (await app.get('/api/orders/' + runningOrder + '/trace.csv')).text();
  assert.match(csv, /"判废停用","invalid"/u);
});

test('封存操作的非法输入与状态冲突通过 HTTP 错误返回，版次不前进', async t => {
  const app = await serve(t);
  const before = (await (await app.get('/api/board')).json()).revision;
  const missing = await app.post('seal', {lotId: 'B-21', reason: '   '}, 'seal_bad1');
  assert.equal(missing.status, 422);
  assert.equal((await missing.json()).error, 'invalid_input');
  const unknown = await app.post('seal', {lotId: 'B-99', reason: 'x'}, 'seal_bad2');
  assert.equal(unknown.status, 404);
  const releaseEarly = await app.post('release', {lotId: 'B-21', note: '无封存'}, 'release_bad');
  assert.equal(releaseEarly.status, 409);
  assert.equal((await releaseEarly.json()).error, 'lot_not_sealed');
  const after = (await (await app.get('/api/board')).json()).revision;
  assert.equal(after, before);
  void proposal;
});
