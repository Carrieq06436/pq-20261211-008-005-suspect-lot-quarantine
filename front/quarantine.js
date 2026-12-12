import {field, form, input, node, select} from './dom.js';

const statusText = {active: '正常', sealed: '封存中', scrapped: '判废停用'};

export function quarantineControls(lots, send) {
  const usable = lots.filter(lot => lot.status !== 'scrapped');
  return node('div', {class: 'quarantine'},
    node('h3', {}, '存疑材料批封存'),
    node('p', {class: 'muted'}, '封存后剩余库存立即冻结，待开工单可改签或撤单，在途试次不得放行，待交接样机暂停签收。'),
    form('发起封存', values => send('seal', values), [
      field('材料批', select('lotId', usable.map(lot => ({
        id: lot.id, name: `${lot.name} · ${statusText[lot.status]}`,
      })))),
      field('封存原因', input('reason', {maxlength: 160, placeholder: '如：厚度标签疑似错标'})),
    ]),
    lots.filter(lot => lot.status === 'sealed').map(lot => node('article', {class: 'subcard hold-card'},
      node('h3', {}, `${lot.name} · 封存中`),
      node('p', {}, `封存原因：${lot.quarantine.reason}`),
      node('p', {class: 'muted'}, `封存时间：${lot.quarantine.at}`),
      form('核验解封', values => send('release', {lotId: lot.id, ...values}), [
        field('核验说明', input('note', {maxlength: 160, placeholder: '复检结论'})),
      ]),
      form('判废停用', values => send('scrap', {lotId: lot.id, ...values}), [
        field('判废说明', input('note', {maxlength: 160, placeholder: '确认错标的判废依据'})),
      ]))));
}
