// AI 表格 · Client 半（零构建）。
//
// 1. 侧边栏「全局面板」注册「AI 表格」图标（sidebar.panellist）。
// 2. 中央面板注册同 id 的启动页（main key = ai-sheet）：显示实际地址、
//    在浏览器中打开、复制地址、地址覆盖设置、表格列表与「开启 AI 表格会话」。
// 3. 安装了 dsh-better-sidebar 时，通过 ctx.betterSidebar 再注册一个
//    「AI 表格」页签：打开就是当前 /ai-sheet/ 应用页面（内嵌 iframe）。
window.__ModuleLoader__.load({
  id: 'dsh-ai-sheet', // 必须与 package.json 的 name 一致
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const h = React.createElement;

    const NS = 'ai-sheet';
    const PANEL_ID = 'ai-sheet';
    const APP_PATH = '/ai-sheet/';
    const STATE_PATH = '/api/ai-sheet/state';
    const SETTINGS_PATH = '/api/ai-sheet/settings';
    const OPEN_PATH = '/api/ai-sheet/open';

    const zh = {
      panel: 'AI 表格',
      title: 'AI 表格（网页版）',
      desc: '表格应用在系统浏览器里运行；DSH 的「AI表格模式」通过工具读写同一份表格数据。端口由 DSH 决定，地址会自动更新。',
      open: '打开表格',
      copy: '复制地址',
      copied: '已复制',
      copyFailed: '复制失败，请手动选择地址',
      startSession: '开启 AI 表格会话',
      startSessionFailed: '当前客户端不支持直接新建会话，请手动新建并选择「AI表格模式」。',
      sheetCount: '表格',
      dataDir: '数据',
      status: '状态',
      ready: '地址已就绪',
      unavailable: '等待 DSH 地址',
      address: '地址',
      advanced: '地址设置（可选）',
      addressHint: '覆盖只用于「打开表格」和「复制地址」，不改变 DSH 的端口；端口请在 DSH 的 webServer 配置里改。地址需指向 /ai-sheet/，反向代理需同时转发 /ai-sheet 与 /api/ai-sheet。',
      overridePlaceholder: '例如 http://127.0.0.1:7000/ai-sheet/',
      save: '保存',
      reset: '恢复自动',
      saved: '已保存',
      auto: '自动',
      custom: '自定义',
      sheets: '表格列表',
      noSheets: '还没有表格。打开应用后点「+ 新建表格」即可。',
      openSheet: '打开',
      current: '当前',
      updated: '更新于 {time}',
      rowsCols: '{rows} 行 × {cols} 列',
      openFailed: '打开失败：{msg}',
      loadFailed: '读取状态失败：{msg}',
      refresh: '刷新',
      settingsFailed: '保存失败：{msg}',
      tabDesc: '当前 AI 表格应用页面（内嵌）。可刷新，或在系统浏览器中打开。',
      tabRefresh: '刷新页面',
      tabOpenExternal: '在浏览器打开'
    };
    const en = {
      panel: 'AI Sheet',
      title: 'AI Sheet (web app)',
      desc: 'The sheet app runs in your system browser; AI Sheet mode in DSH reads and writes the same data through tools. The port belongs to DSH and the address updates automatically.',
      open: 'Open sheet app',
      copy: 'Copy address',
      copied: 'Copied',
      copyFailed: 'Copy failed; select the address manually',
      startSession: 'Start AI Sheet session',
      startSessionFailed: 'This client cannot start a session directly. Create one and choose AI Sheet mode.',
      sheetCount: 'Sheets',
      dataDir: 'Data',
      status: 'Status',
      ready: 'Address ready',
      unavailable: 'Waiting for DSH address',
      address: 'Address',
      advanced: 'Address override (optional)',
      addressHint: 'The override only affects “Open sheet app” and “Copy address”; it does not change the DSH port (edit the DSH webServer config for that). It must point at /ai-sheet/; a reverse proxy must forward both /ai-sheet and /api/ai-sheet.',
      overridePlaceholder: 'e.g. http://127.0.0.1:7000/ai-sheet/',
      save: 'Save',
      reset: 'Use automatic',
      saved: 'Saved',
      auto: 'Auto',
      custom: 'Custom',
      sheets: 'Sheets',
      noSheets: 'No sheets yet. Open the app and create one.',
      openSheet: 'Open',
      current: 'Current',
      updated: 'Updated {time}',
      rowsCols: '{rows} rows × {cols} cols',
      openFailed: 'Open failed: {msg}',
      loadFailed: 'Failed to load state: {msg}',
      refresh: 'Refresh',
      settingsFailed: 'Save failed: {msg}',
      tabDesc: 'The current AI Sheet app page, embedded. Refresh it or open it in your browser.',
      tabRefresh: 'Reload page',
      tabOpenExternal: 'Open in browser'
    };

    function fmt(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (_, key) => (values && values[key] !== undefined ? String(values[key]) : ''));
    }

    function formatTime(value) {
      if (!value) return '';
      try {
        return new Date(value).toLocaleString();
      } catch {
        return String(value);
      }
    }

    async function api(path, options = {}) {
      const res = await fetch(path, {
        method: options.method || 'GET',
        headers: options.body === undefined ? undefined : { 'content-type': 'application/json' },
        body: options.body === undefined ? undefined : JSON.stringify(options.body)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    }

    // ---- 图标 ----

    function PanelIcon({ size = 18, active = false }) {
      const color = active ? 'var(--dsw-alias-brand-primary, #4c8bf5)' : 'var(--dsw-alias-label-secondary, #888)';
      const cells = [];
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          cells.push(h('rect', {
            key: `${r}-${c}`,
            x: 4 + c * 9.4,
            y: 4 + r * 9.4,
            width: 7.4,
            height: 7.4,
            rx: 1.6,
            fill: r === 0 ? color : 'none',
            stroke: color,
            strokeWidth: 1.5,
            opacity: r === 0 ? 0.9 : 0.65
          }));
        }
      }
      return h('svg', { width: size, height: size, viewBox: '0 0 36 36', 'aria-hidden': 'true', style: { display: 'block' } }, cells);
    }

    // ---- 启动页 ----

    const pageStyle = {
      padding: '28px 32px 40px',
      maxWidth: '920px',
      color: 'var(--dsw-alias-label-primary, #222)',
      overflow: 'auto',
      height: '100%',
      boxSizing: 'border-box'
    };
    const secondary = { color: 'var(--dsw-alias-label-secondary, #777)' };
    const buttonBase = {
      height: '34px',
      padding: '0 16px',
      borderRadius: '8px',
      fontSize: '13px',
      cursor: 'pointer',
      border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.25))',
      background: 'var(--dsw-alias-bg-layer-1, transparent)',
      color: 'var(--dsw-alias-label-primary, #222)'
    };
    const primaryButton = {
      ...buttonBase,
      background: 'var(--dsw-alias-label-primary, #1f1f1f)',
      color: 'var(--dsw-alias-bg-base, #fff)',
      borderColor: 'var(--dsw-alias-label-primary, #1f1f1f)'
    };
    const smallButton = { ...buttonBase, height: '28px', padding: '0 10px', fontSize: '12px' };
    const inputStyle = {
      width: '100%',
      height: '34px',
      padding: '0 10px',
      borderRadius: '8px',
      border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.25))',
      background: 'var(--dsw-alias-bg-layer-1, transparent)',
      color: 'var(--dsw-alias-label-primary, #222)',
      fontSize: '13px',
      boxSizing: 'border-box'
    };

    function PanelPage({ t, workspace }) {
      const [state, setState] = React.useState(null);
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [settingsNotice, setSettingsNotice] = React.useState('');
      const [draft, setDraft] = React.useState('');
      const [advanced, setAdvanced] = React.useState(false);
      const draftTouched = React.useRef(false);

      const refresh = React.useCallback(async () => {
        try {
          const next = await api(STATE_PATH);
          setState(next);
          // 用户正在编辑地址时不要用轮询结果覆盖草稿
          if (!draftTouched.current) setDraft(next.publicUrl || '');
          setError('');
        } catch (e) {
          setError(fmt(t('loadFailed'), { msg: e.message }));
        }
      }, [t]);

      React.useEffect(() => {
        refresh();
        const timer = setInterval(refresh, 8000);
        return () => clearInterval(timer);
      }, [refresh]);

      const flash = (text) => {
        setNotice(text);
        setTimeout(() => setNotice(''), 2000);
      };

      async function open(sheetId) {
        try {
          await api(OPEN_PATH, { method: 'POST', body: sheetId === undefined ? {} : { sheet_id: sheetId } });
          setError('');
        } catch (e) {
          setError(fmt(t('openFailed'), { msg: e.message }));
        }
      }

      async function copy() {
        const url = state && state.url;
        if (!url) return;
        try {
          await navigator.clipboard.writeText(url);
          flash(t('copied'));
        } catch {
          setError(t('copyFailed'));
        }
      }

      async function startSession() {
        try {
          if (workspace && typeof workspace.startSession === 'function') {
            workspace.startSession(undefined, { agentPreset: 'ai-sheet' });
          } else {
            setError(t('startSessionFailed'));
          }
        } catch (e) {
          setError(e.message);
        }
      }

      async function saveUrl() {
        try {
          const next = await api(SETTINGS_PATH, { method: 'POST', body: { publicUrl: draft } });
          setState(next);
          draftTouched.current = false;
          setDraft(next.publicUrl || '');
          setError('');
          setSettingsNotice(t('saved'));
          setTimeout(() => setSettingsNotice(''), 2000);
        } catch (e) {
          setError(fmt(t('settingsFailed'), { msg: e.message }));
        }
      }

      async function resetUrl() {
        try {
          const next = await api(SETTINGS_PATH, { method: 'POST', body: { publicUrl: '' } });
          setState(next);
          draftTouched.current = false;
          setDraft('');
          setError('');
          setSettingsNotice(t('saved'));
          setTimeout(() => setSettingsNotice(''), 2000);
        } catch (e) {
          setError(fmt(t('settingsFailed'), { msg: e.message }));
        }
      }

      const url = (state && state.url) || '';
      const autoUrl = (state && state.autoUrl) || '';
      const sheets = (state && state.sheets) || [];
      const isCustom = !!(state && state.publicUrl);

      return h(
        'div',
        { style: pageStyle },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '10px' } },
          h('div', { style: { width: 34, height: 34, display: 'flex', alignItems: 'center', justifyContent: 'center' } }, h(PanelIcon, { size: 30, active: true })),
          h('h2', { style: { margin: 0, fontSize: '20px', fontWeight: 600 } }, t('title'))
        ),
        h('p', { style: { ...secondary, margin: '0 0 18px', fontSize: '13px', lineHeight: 1.7 } }, t('desc')),
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginBottom: '14px' } },
          h('button', { type: 'button', style: primaryButton, onClick: () => open(), disabled: !url }, t('open')),
          h('button', { type: 'button', style: buttonBase, onClick: copy, disabled: !url }, t('copy')),
          h('span', { style: { ...secondary, fontSize: '12px', marginLeft: '4px' } }, notice || '')
        ),
        h(
          'div',
          { style: { ...secondary, display: 'flex', flexWrap: 'wrap', gap: '18px', fontSize: '12px', marginBottom: '14px' } },
          h('span', null, `${t('sheetCount')}: ${state ? state.count : '—'}`),
          h('span', null, `${t('status')}: ${url ? t('ready') : t('unavailable')}`),
          h('span', null, `${t('address')}: ${isCustom ? t('custom') : t('auto')}`)
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
          h('label', { htmlFor: 'ai-sheet-address', style: { ...secondary, fontSize: '13px', flex: '0 0 auto' } }, t('address')),
          h('input', {
            id: 'ai-sheet-address',
            readOnly: true,
            value: url,
            'aria-label': t('address'),
            onFocus: (e) => e.target.select(),
            style: { ...inputStyle, flex: 1 }
          })
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '10px', marginTop: '18px', flexWrap: 'wrap' } },
          h('button', { type: 'button', style: buttonBase, onClick: startSession }, t('startSession'))
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', margin: '26px 0 10px' } },
          h('h3', { style: { fontSize: '14px', margin: 0 } }, t('sheets')),
          h('button', { type: 'button', style: smallButton, onClick: refresh }, t('refresh'))
        ),
        sheets.length === 0
          ? h('div', { style: { ...secondary, fontSize: '13px' } }, t('noSheets'))
          : h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.2))', borderRadius: '10px', overflow: 'hidden' } },
              ...sheets.map((s, index) =>
                h(
                  'div',
                  {
                    key: s.id,
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      padding: '10px 14px',
                      borderTop: index === 0 ? 'none' : '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.15))',
                      background: s.is_active ? 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.05))' : 'transparent'
                    }
                  },
                  h('span', { style: { fontSize: '13px', flex: '0 0 auto', ...secondary } }, `id=${s.id}`),
                  h(
                    'span',
                    { style: { fontSize: '13px', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    s.name,
                    s.is_active ? h('span', { style: { ...secondary, marginLeft: '8px', fontSize: '11px' } }, `· ${t('current')}`) : null
                  ),
                  h('span', { style: { ...secondary, fontSize: '12px', flex: '0 0 auto' } }, fmt(t('rowsCols'), { rows: s.rows, cols: s.cols })),
                  h('span', { style: { ...secondary, fontSize: '12px', flex: '0 0 auto' } }, fmt(t('updated'), { time: formatTime(s.updated_at) })),
                  h('button', { type: 'button', style: smallButton, onClick: () => open(s.id) }, t('openSheet'))
                )
              )
            ),
        h(
          'div',
          { style: { marginTop: '18px' } },
          h(
            'button',
            {
              type: 'button',
              style: smallButton,
              'aria-expanded': advanced,
              onClick: () => setAdvanced(!advanced)
            },
            (advanced ? '▾ ' : '▸ ') + t('advanced')
          ),
          advanced &&
            h(
              'div',
              { style: { marginTop: '10px', padding: '12px', borderRadius: '10px', background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.06))' } },
              h('div', { style: { ...secondary, fontSize: '12px', marginBottom: '8px', lineHeight: 1.6 } }, t('addressHint')),
              h('input', {
                value: draft,
                placeholder: autoUrl || t('overridePlaceholder'),
                'aria-label': t('advanced'),
                onChange: (e) => {
                  draftTouched.current = true;
                  setDraft(e.target.value);
                },
                style: inputStyle
              }),
              h(
                'div',
                { style: { display: 'flex', gap: '8px', marginTop: '10px', alignItems: 'center', flexWrap: 'wrap' } },
                h('button', { type: 'button', style: primaryButton, onClick: saveUrl }, t('save')),
                h('button', { type: 'button', style: buttonBase, onClick: resetUrl }, t('reset')),
                h('span', { style: { ...secondary, fontSize: '12px' } }, settingsNotice || ''),
                h('span', { style: { ...secondary, fontSize: '12px' } }, autoUrl ? `${t('auto')}: ${autoUrl}` : '')
              ),
              h('div', { style: { ...secondary, fontSize: '12px', marginTop: '10px', wordBreak: 'break-all' } }, `${t('dataDir')}: ${state ? state.dataDir : '—'}`)
            )
        ),
        error &&
          h('div', { style: { color: 'var(--dsw-alias-state-error-primary, #d33)', fontSize: '12px', marginTop: '12px' } }, error)
      );
    }

    // ---- Better Sidebar 页签：内嵌当前 AI 表格页面 ----

    function SheetTab({ t }) {
      const [frameKey, setFrameKey] = React.useState(0);
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: 'var(--dsw-alias-bg-base, #fff)' } },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              flex: '0 0 auto',
              padding: '6px 8px',
              borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.2))'
            }
          },
          h(
            'span',
            {
              style: {
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontSize: '12px',
                ...secondary
              }
            },
            t('panel')
          ),
          h('button', { type: 'button', style: smallButton, onClick: () => setFrameKey((value) => value + 1) }, t('tabRefresh')),
          h(
            'button',
            {
              type: 'button',
              style: smallButton,
              onClick: () => {
                try {
                  window.open(APP_PATH, '_blank', 'noopener');
                } catch {
                  /* 弹窗被拦截时保持页签内页面可用 */
                }
              }
            },
            t('tabOpenExternal')
          )
        ),
        h('iframe', {
          key: frameKey,
          src: APP_PATH,
          title: t('panel'),
          style: { flex: 1, width: '100%', minHeight: 0, border: 0, display: 'block' }
        })
      );
    }

    // ---- 注册 ----

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ai-sheet: dictionaries');
      const t = ctx.locale.bind(NS);

      ctx.slots.inject('main', () =>
        ctx.slots.register(
          {
            name: 'main',
            key: PANEL_ID,
            locale: NS,
            inject: () => ({ t, workspace: ctx.get('uiWorkspace') })
          },
          PanelPage
        )
      );

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 20,
            locale: NS,
            label: () => t('panel')
          },
          PanelIcon
        )
      );

      // dsh-better-sidebar 是可选依赖：只有宿主提供了 ctx.betterSidebar 时才注册页签。
      // 页签内容直接内嵌 /ai-sheet/，打开即当前表格应用页面。
      ctx.inject(['betterSidebar'], (sidebarCtx) => {
        sidebarCtx.effect(
          () =>
            sidebarCtx.betterSidebar.registerTab({
              id: 'ai-sheet:app',
              title: () => t('panel'),
              description: () => t('tabDesc'),
              icon: (size) => h(PanelIcon, { size }),
              order: 20,
              single: true,
              component: () => h(SheetTab, { t })
            }),
          'ai-sheet: better sidebar tab'
        );
      });
    }

    exports.apply = apply;
    exports.inject = ['slots', 'locale', 'uiWorkspace'];
    return module.exports;
  }
});
