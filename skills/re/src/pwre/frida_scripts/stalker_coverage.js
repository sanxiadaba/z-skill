/*
 * Stalker coverage：记录函数调用覆盖，用来回答"这段代码到底跑了没有"。
 * 用法：re dyn spawn <dev> <pkg> --script stalker_coverage.js --stay 10
 * 结果通过 rpc 导出：rpc.exports.dump() -> [{module, offset, count}, ...]
 */
'use strict';

var hits = new Map();
var stalker = null;
var targetModule = null;

function bump(address) {
  var mod = Process.findModuleByAddress(address);
  if (mod === null) return;
  if (targetModule !== null && mod.name !== targetModule) return;
  var offset = address.sub(mod.base).toInt32();
  var key = mod.name + ':' + offset.toString(16);
  hits.set(key, (hits.get(key) || 0) + 1);
}

function startCoverage(moduleName) {
  targetModule = moduleName || null;
  hits.clear();
  if (stalker !== null) stalker.stop();
  stalker = Stalker.new({
    eventSink: {
      onReceive: function (events) {
        for (var i = 0; i < events.length; i++) {
          var event = events[i];
          if (event.type === 'call') bump(event.target);
        }
      }
    }
  });
  stalker.start(Thread.currentThread().id);
  return 'started';
}

function stopCoverage() {
  if (stalker !== null) {
    stalker.stop();
    stalker = null;
  }
  var rows = [];
  hits.forEach(function (count, key) {
    var parts = key.split(':');
    rows.push({ module: parts[0], offset: parts[1], count: count });
  });
  rows.sort(function (a, b) { return b.count - a.count; });
  return rows;
}

rpc.exports = {
  start: startCoverage,
  stop: stopCoverage,
  dump: stopCoverage
};
