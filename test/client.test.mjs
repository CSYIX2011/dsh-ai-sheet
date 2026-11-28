import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

/** 以最小 React / cordis 替身加载零构建的 client.js，并返回模块导出。 */
function loadClient() {
  let definition = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (def) => {
          definition = def;
        }
      }
    }
  };
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  assert.ok(definition, 'client.js 必须调用 window.__ModuleLoader__.load');

  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
    useEffect: () => {}
  };
  const module = definition.factory((specifier) => {
    if (specifier === 'react') return React;
    throw new Error('unexpected require: ' + specifier);
  });
  return { definition, module };
}

/** 记录 slots / betterSidebar 注册的假 cordis 上下文。 */
function makeContext({ betterSidebar = true } = {}) {
  const slots = [];
  const tabs = [];
  const effects = [];
  const ctx = {
    locale: {
      register: () => () => {},
      bind: () => (key) => key
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (options) => {
        slots.push(options);
        return () => {};
      }
    },
    effect: (fn, label) => {
      effects.push(label);
      return fn();
    },
    inject: (deps, callback) => {
      if (!betterSidebar || !deps.includes('betterSidebar')) return () => {};
      callback({
        ...ctx,
        betterSidebar: {
          registerTab: (descriptor) => {
            tabs.push(descriptor);
            return () => {};
          }
        }
      });
      return () => {};
    },
    get: () => undefined
  };
  return { ctx, slots, tabs, effects };
}

test('模块 id 与 package.json 的 name 一致', () => {
  const { definition } = loadClient();
  assert.equal(definition.id, pkg.name);
});

test('注册现有的启动页与侧边栏入口', () => {
  const { module } = loadClient();
  const { ctx, slots } = makeContext();
  module.apply(ctx);

  const main = slots.find((slot) => slot.name === 'main');
  const panel = slots.find((slot) => slot.name === 'sidebar.panellist');
  assert.ok(main, '缺少 main 启动页');
  assert.equal(main.key, 'ai-sheet');
  assert.ok(panel, '缺少 sidebar.panellist 入口');
  assert.equal(panel.id, 'ai-sheet');
});

test('存在 ctx.betterSidebar 时注册 AI 表格页签', () => {
  const { module } = loadClient();
  const { ctx, tabs } = makeContext();
  module.apply(ctx);

  assert.equal(tabs.length, 1);
  const tab = tabs[0];
  assert.equal(tab.id, 'ai-sheet:app');
  assert.equal(tab.single, true);
  assert.equal(tab.order, 20);
  assert.equal(tab.title(), 'panel');
  assert.equal(tab.description(), 'tabDesc');
  assert.equal(typeof tab.icon, 'function');
  assert.equal(typeof tab.component, 'function');
});

test('页签组件内嵌 /ai-sheet/ 页面', () => {
  const { module } = loadClient();
  const { ctx, tabs } = makeContext();
  module.apply(ctx);

  const wrapper = tabs[0].component();
  assert.equal(typeof wrapper.type, 'function', '页签组件应由 React 组件包装');
  const element = wrapper.type(wrapper.props);
  assert.equal(element.type, 'div');
  const iframe = element.children.find((child) => child && child.type === 'iframe');
  assert.ok(iframe, '页签必须渲染 iframe');
  assert.equal(iframe.props.src, '/ai-sheet/');
  assert.equal(iframe.props.title, 'panel');
});

test('没有 better-sidebar 时静默跳过页签注册', () => {
  const { module } = loadClient();
  const { ctx, tabs, slots } = makeContext({ betterSidebar: false });
  assert.doesNotThrow(() => module.apply(ctx));
  assert.equal(tabs.length, 0);
  assert.ok(slots.find((slot) => slot.name === 'main'), '其它注册不受影响');
});
