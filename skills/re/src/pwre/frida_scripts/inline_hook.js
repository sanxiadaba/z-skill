/*
 * inline hook 模板：用 Interceptor 挂钩一个导出函数，记录参数与返回值。
 * 用法：re dyn spawn <dev> <pkg> --script inline_hook.js --stay 10
 * 连接后在 console 调 rpc.exports.hook('libfoo.so', 'target_func')。
 */
'use strict';

var hooks = [];

function hookExport(moduleName, symbol) {
  var address = Module.findExportByName(moduleName, symbol);
  if (address === null) {
    console.log('[inline_hook] 找不到 ' + moduleName + '!' + symbol);
    return 'not-found';
  }
  var listener = Interceptor.attach(address, {
    onEnter: function (args) {
      this.args = [];
      for (var i = 0; i < 4; i++) {
        this.args.push(args[i] === null ? null : args[i].toString());
      }
      console.log('[inline_hook] ' + symbol + ' enter: ' + JSON.stringify(this.args));
    },
    onLeave: function (retval) {
      console.log('[inline_hook] ' + symbol + ' leave: ' + retval.toString());
    }
  });
  hooks.push({ module: moduleName, symbol: symbol, address: address.toString(), listener: listener });
  return 'ok';
}

function unhookAll() {
  for (var i = 0; i < hooks.length; i++) {
    hooks[i].listener.detach();
  }
  hooks = [];
  return 'detached';
}

rpc.exports = {
  hook: hookExport,
  unhook: unhookAll,
  list: function () {
    return hooks.map(function (h) {
      return { module: h.module, symbol: h.symbol, address: h.address };
    });
  }
};
