import assert from 'node:assert/strict';
import test from 'node:test';
import {amounts} from '../workshop/inventory.js';
import {board, detail, stock, trace, traceCsv, transfers} from '../ledger/views.js';
import {checkFloor} from '../ledger/consistency.js';
import {approved, checking, proposal, reserved, state} from './support.js';

function seal(app, lotId = 'B-21', reason = '厚度标签疑似错标') {
  return app.next('seal', {lotId, reason});
}

test('封存立即冻结剩余库存并阻止新备料，已存在的预留保留在冻结余额内', t => {
  const app = state(t);
  const orderId = reserved(app);
  seal(app);
  const floor = app.read();
  assert.equal(floor.lots['B-21'].status, 'sealed');
  assert.deepEqual(amounts(floor.lots['B-21']),
    {received: 18, consumed: 0, reserved: 4, frozen: 14, available: 0});
  assert.equal(detail(floor, orderId).lot.status, 'sealed');
  assert.throws(() => app.next('plan', {orderId: app.next('create', proposal).orderId,
    stationId: 'M-01', lotId: 'B-21'}), {code: 'lot_sealed'});
  const draftId = app.next('create', {...proposal, title: '另一台外壳'}).orderId;
  const options = detail(app.read(), draftId);
  assert.equal(options.lotOptions.find(lot => lot.id === 'B-21').code, 'lot_sealed');
});

test('封存批不能重复封存，判废批不能再封存，只接受文字原因', t => {
  const app = state(t);
  seal(app);
  assert.throws(() => seal(app), {code: 'lot_sealed'});
  app.next('scrap', {lotId: 'B-21', note: '确认错标'});
  assert.throws(() => seal(app), {code: 'lot_scrapped'});
  const other = state(t);
  assert.throws(() => other.next('seal', {lotId: 'B-21', reason: '  '}), {code: 'invalid_input'});
  assert.throws(() => other.next('seal', {lotId: 'B-99', reason: 'x'}), {code: 'not_found'});
});

test('封存后待开工单禁止开工，可改签到未封存且余量充足的匹配批，原预留回到冻结余额', t => {
  const app = state(t);
  const orderId = reserved(app);
  seal(app);
  const sealed = app.read();
  assert.deepEqual(detail(sealed, orderId).actions, ['relot', 'start', 'cancel']);
  assert.equal(detail(sealed, orderId).start.code, 'lot_sealed');
  assert.throws(() => app.next('start', {orderId, operator: '当班甲'}), {code: 'lot_sealed'});
  assert.throws(() => app.next('relot', {orderId, lotId: 'F-08'}), {code: 'material_mismatch'});
  app.next('relot', {orderId, lotId: 'B-22'});
  const moved = app.read();
  assert.equal(moved.orders[orderId].phase, 'reserved');
  assert.equal(moved.orders[orderId].attempts[0].material.lotId, 'B-22');
  assert.equal(moved.orders[orderId].attempts[0].material.status, 'held');
  assert.deepEqual(amounts(moved.lots['B-21']),
    {received: 18, consumed: 0, reserved: 0, frozen: 18, available: 0});
  assert.deepEqual(amounts(moved.lots['B-22']),
    {received: 8, consumed: 0, reserved: 4, frozen: 0, available: 4});
  assert.doesNotThrow(() => checkFloor(moved));
  app.next('start', {orderId, operator: '当班甲'});
  assert.equal(app.read().lots['B-22'].consumed, 4);
});

test('未封存批的预留不允许改签；封存批上也不能改签到封存批', t => {
  const app = state(t);
  const orderId = reserved(app);
  assert.throws(() => app.next('relot', {orderId, lotId: 'B-22'}), {code: 'lot_not_sealed'});
  seal(app);
  seal(app, 'B-22', '阻燃等级存疑');
  assert.throws(() => app.next('relot', {orderId, lotId: 'B-22'}), {code: 'lot_sealed'});
});

test('封存期间可主动撤单，释放量回到封存批冻结余额，绝不进入可用库存', t => {
  const app = state(t);
  const orderId = reserved(app);
  seal(app);
  app.next('cancel', {orderId, reason: '等复检结论'});
  const floor = app.read();
  assert.deepEqual(amounts(floor.lots['B-21']),
    {received: 18, consumed: 0, reserved: 0, frozen: 18, available: 0});
  assert.equal(floor.orders[orderId].phase, 'canceled');
});

test('试制中的工单封存后允许继续办结释放工位，但封存未解除前不得交接', t => {
  const app = state(t);
  const orderId = checking(app);
  seal(app);
  const running = app.read();
  assert.equal(running.orders[orderId].phase, 'checking');
  app.next('inspect', {orderId, inspector: '检验岗', criteria: {尺寸: true, 边缘: true}});
  const accepted = app.read();
  assert.equal(accepted.orders[orderId].phase, 'accepted');
  assert.equal(detail(accepted, orderId).handoff.code, 'handoff_sealed');
  assert.throws(() => app.next('handoff', {
    orderId, recipient: '保管员', location: '样机柜', receipt: 'G-10',
  }), {code: 'handoff_sealed'});
  assert.equal(transfers(accepted).items[0].lot.status, 'sealed');
});

test('其他正常批次的工单在封存期间照常终检与交接', t => {
  const app = state(t);
  const blocked = approved(app);
  const secondId = app.next('create', {...proposal, title: '备用外壳'}).orderId;
  app.next('plan', {orderId: secondId, stationId: 'M-02', lotId: 'B-22'});
  app.next('start', {orderId: secondId, operator: '当班乙'});
  app.next('conclude', {orderId: secondId, outcome: 'made'});
  app.next('inspect', {orderId: secondId, inspector: '检验岗', criteria: {尺寸: true, 边缘: true}});
  seal(app);
  assert.equal(app.read().orders[blocked].attempts[0].material.lotId, 'B-21');
  assert.equal(app.read().orders[secondId].attempts[0].material.lotId, 'B-22');
  assert.doesNotThrow(() => app.next('handoff', {
    orderId: secondId, recipient: '保管员', location: '样机柜', receipt: 'G-11',
  }));
  assert.equal(app.read().orders[secondId].phase, 'delivered');
});

test('核验解封后冻结余额恢复可用，原预留工单恢复可开工，暂停交接的样机恢复签收', t => {
  const app = state(t);
  const reservedOrder = reserved(app);
  const acceptedOrder = approved(app);
  seal(app);
  assert.throws(() => app.next('start', {orderId: reservedOrder, operator: '甲'}), {code: 'lot_sealed'});
  app.next('release', {lotId: 'B-21', note: '复检厚度合格'});
  const floor = app.read();
  assert.equal(floor.lots['B-21'].status, 'active');
  assert.deepEqual(amounts(floor.lots['B-21']),
    {received: 18, consumed: 4, reserved: 4, frozen: 0, available: 10});
  assert.equal(detail(floor, reservedOrder).start.ok, true);
  assert.equal(detail(floor, acceptedOrder).handoff, null);
  app.next('handoff', {
    orderId: acceptedOrder, recipient: '保管员', location: '样机柜', receipt: 'G-12',
  });
  assert.equal(app.read().orders[acceptedOrder].phase, 'delivered');
});

test('非封存批不能执行解封', t => {
  const app = state(t);
  assert.throws(() => app.next('release', {lotId: 'B-21', note: '无封存'}), {code: 'lot_not_sealed'});
});

test('判废把剩余实物永久转入判废隔离，未开工预留自动解除并回到可重新备料状态', t => {
  const app = state(t);
  const first = reserved(app);
  const second = reserved(app, {title: '第二台外壳'});
  seal(app);
  app.next('scrap', {lotId: 'B-21', note: '确认厚度错标'});
  const floor = app.read();
  const lot = floor.lots['B-21'];
  assert.equal(lot.status, 'scrapped');
  assert.equal(lot.scrapped.remaining, 10);
  assert.deepEqual(amounts(lot),
    {received: 18, consumed: 0, reserved: 0, frozen: 0, available: 0});
  for (const id of [first, second]) {
    assert.equal(floor.orders[id].phase, 'draft');
    assert.equal(floor.orders[id].attempts[0].status, 'canceled');
    assert.equal(floor.orders[id].attempts[0].material.status, 'released');
    assert.deepEqual(detail(floor, id).actions, ['plan', 'cancel']);
  }
  assert.doesNotThrow(() => checkFloor(floor));
  assert.throws(() => app.next('seal', {lotId: 'B-21', reason: '再次封存'}), {code: 'lot_scrapped'});
  assert.throws(() => app.next('release', {lotId: 'B-21', note: '恢复'}), {code: 'lot_not_sealed'});
});

test('有复做历史的工单判废后回到待复做，可重新备料且不能选判废批', t => {
  const app = state(t);
  const orderId = reserved(app);
  app.next('start', {orderId, operator: '当班甲'});
  app.next('conclude', {orderId, outcome: 'failed', note: '夹具问题'});
  app.next('plan', {orderId, stationId: 'M-01', lotId: 'B-21'});
  seal(app);
  app.next('scrap', {lotId: 'B-21', note: '错标确认'});
  const floor = app.read();
  assert.equal(floor.orders[orderId].phase, 'failed');
  assert.equal(floor.orders[orderId].attempts.at(-1).status, 'canceled');
  assert.throws(() => app.next('plan', {orderId, stationId: 'M-01', lotId: 'B-21'}), {code: 'lot_scrapped'});
  app.next('plan', {orderId, stationId: 'M-02', lotId: 'B-22'});
  assert.equal(app.read().orders[orderId].phase, 'reserved');
});

test('待终检与待交接的关联试次判废后标记失效并转待复做，保留耗用与检验痕迹', t => {
  const app = state(t);
  const acceptedOrder = approved(app);
  const checkingOrder = checking(app);
  seal(app);
  app.next('scrap', {lotId: 'B-21', note: '阻燃等级错标'});
  const floor = app.read();
  for (const id of [acceptedOrder, checkingOrder]) {
    const order = floor.orders[id];
    assert.equal(order.phase, 'failed');
    assert.equal(order.attempts[0].status, 'invalid');
    assert.equal(order.attempts[0].material.status, 'consumed');
  }
  const acceptedAttempt = floor.orders[acceptedOrder].attempts[0];
  assert.equal(acceptedAttempt.inspection.passed, true);
  assert.equal(acceptedAttempt.handoff, undefined);
  assert.doesNotThrow(() => checkFloor(floor));
  assert.equal(trace(floor, acceptedOrder).events.at(-1).kind, 'lot_scrap_warning');
});

test('试制中工单未办结前不能判废，办结后判废试次失效', t => {
  const app = state(t);
  const orderId = reserved(app);
  app.next('start', {orderId, operator: '当班甲'});
  seal(app);
  assert.throws(() => app.next('scrap', {lotId: 'B-21', note: '错标'}), {code: 'lot_in_trial'});
  app.next('conclude', {orderId, outcome: 'made'});
  app.next('scrap', {lotId: 'B-21', note: '错标'});
  assert.equal(app.read().orders[orderId].attempts[0].status, 'invalid');
  assert.equal(app.read().orders[orderId].phase, 'failed');
});

test('已签收交接的历史工单保留签收事实，追溯中追加批次后续判废警示', t => {
  const app = state(t);
  const orderId = approved(app);
  app.next('handoff', {orderId, recipient: '保管员', location: '样机柜', receipt: 'G-20'});
  seal(app);
  app.next('scrap', {lotId: 'B-21', note: '事后确认错标'});
  const floor = app.read();
  const order = floor.orders[orderId];
  assert.equal(order.phase, 'delivered');
  assert.equal(order.attempts[0].status, 'delivered');
  assert.equal(order.attempts[0].handoff.receipt, 'G-20');
  const report = trace(floor, orderId);
  const warning = report.events.find(event => event.kind === 'lot_scrap_warning');
  assert.ok(warning, '追溯应包含判废警示');
  assert.equal(warning.lotId, 'B-21');
  assert.doesNotThrow(() => checkFloor(floor));
});

test('封存、改签、解封与判废全过程进入追溯事件与材料台账', t => {
  const app = state(t);
  const orderId = reserved(app);
  seal(app, 'B-21', '厚度存疑');
  app.next('relot', {orderId, lotId: 'B-22'});
  app.next('release', {lotId: 'B-21', note: '复检合格'});
  seal(app, 'B-21', '再次存疑');
  app.next('scrap', {lotId: 'B-21', note: '确认错标'});
  const floor = app.read();
  assert.deepEqual(trace(floor, orderId).events.map(event => event.kind),
    ['submitted', 'reserved', 'lot_sealed', 'relot']);
  const lot = stock(floor).lots.find(item => item.id === 'B-21');
  assert.equal(lot.status, 'scrapped');
  assert.deepEqual(lot.history.map(event => event.kind), ['sealed', 'released', 'sealed', 'scrapped']);
  assert.equal(board(floor).orders.find(item => item.id === orderId).lotStatus, 'active');
});

test('追溯 CSV 增加材料批状态列，判废批显示判废停用', t => {
  const app = state(t);
  const orderId = approved(app);
  seal(app);
  app.next('scrap', {lotId: 'B-21', note: '错标'});
  const csv = traceCsv(trace(app.read(), orderId));
  const lines = csv.split('\r\n');
  assert.match(lines[0], /材料批状态/u);
  assert.match(lines[1], /"B-21","4","consumed","判废停用","invalid"/u);
});
