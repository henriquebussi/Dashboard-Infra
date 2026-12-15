// Run against a local Vite build. Every request is intercepted, including session and telemetry.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const axe = require('axe-core');
const [build = 'dist', out = 'audit/after'] = process.argv.slice(2);
const matrix = [320, 375, 768, 1440].flatMap(width =>
  ['light', 'dark'].flatMap(theme => [false, true].map(real =>
    [`ux-${width}-${real ? 'real' : 'demo'}-${theme}`, 'overview', width, real])));
let scenarios = process.argv.includes('--usability') ? matrix : process.argv.includes('--operational') ? [
  ['15-partial', 'overview'], ['16-empty', 'overview', 375],
  ['17-stale', 'overview'], ['18-reload', 'processing', 768], ['19-preview', 'database', 375],
] : [
  ['01-login'], ['02-login-error', 'login', 375], ['03-overview', 'overview'],
  ['04-mobile', 'overview', 320], ['05-calendar', 'overview', 375],
  ['06-qdrant', 'qdrant', 375], ['07-database', 'database'], ['08-detail', 'database', 375],
  ['09-cloud-dark', 'cloud'], ['10-storage', 'storage', 375],
  ['11-processing', 'processing', 768], ['12-tokens', 'tokens', 768],
  ['13-sla-table', 'sla'], ['14-api-error', 'overview', 375],
];

const legacyNavigation = process.argv.includes('--legacy-navigation');
const only = process.argv.find(arg => arg.startsWith('--only='))?.slice(7);
if (only) scenarios = scenarios.filter(([name]) => only.split(',').includes(name));

async function run(browser, [name, area = 'login', width = 1440, real = Number(name.slice(0, 2)) >= 14]) {
  const errors = [];
  const notes = [];
  const usability = name.startsWith('ux-');
  let requests = 0;
  const page = await browser.newPage({ viewport: {width, height: width < 500 ? 844 : 900},
    locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  if (name === '17-stale') await page.clock.install({time:new Date('2026-12-15T15:00:00Z')});
  else await page.clock.setFixedTime(new Date('2026-12-15T15:00:00Z'));
  await page.addInitScript(dark => {
    localStorage.setItem('dashboard-theme', dark ? 'dark' : 'light');
    localStorage.setItem('ccd-sb100.data-mode', 'real');
  }, name.endsWith('dark'));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/session') return route.fulfill(real
      ? {json: {email: 'teste@example.test', role: 'VIEW_ONLY'}} : {status: 401, json: {}});
    if (name === '19-preview' && url.pathname === '/api/v1/export/snapshot') {
      const item = route.request().postDataJSON().statistics[0];
      if (item.value !== '2.418,125' || item.source !== 'cache' || item.unit !== 'queries/sec' || item.points[0]?.value !== 2418.125)
        errors.push('Valor ou metadados alterados no envio');
      return route.fulfill({body:'controlled preview',contentType:'application/octet-stream'});
    }
    if (url.pathname === '/api/v1/metrics/overview' && name !== '14-api-error') {
      requests++;
      if (name === '17-stale' && requests > 1) return route.fulfill({status:503,json:{}});
      const empty = name === '16-empty';
      const timestamp = '2026-12-15T14:59:00Z';
      const reading = {current_value:99.96, unit:'%', source:'cache', available:true,
        gcp_metric_types:['cloudsql.googleapis.com/database/up'], time_series:[{timestamp,value:99.96}]};
      const absent = {current_value:0,unit:'USD',available:false,source:'unavailable',reason:'Faturamento indisponível'};
      return route.fulfill({json:{
        data_source: empty ? 'unavailable' : 'cache', generated_at:timestamp, active_alerts:[],
        database:name === '19-preview' ? {qps:{...reading,unit:'queries/sec',current_value:2418.125,
          gcp_metric_types:['cloudsql.googleapis.com/database/mysql/queries'],
          time_series:[{timestamp,value:2418.125}]}} : empty ? {} : {qps:{...absent,unit:'queries/sec',metadata:{collection_failed:true}}},
        cloud:{estimated_cost_usd:absent}, storage:{}, processing:{}, tokens:{},
        sla:empty ? {} : {availability_percent:reading},
        monitoring_summary:{health:empty?'NO_COVERAGE':'HEALTHY', observed:empty?0:1,
          total:3,failed:empty?0:1,collection:empty?'no_samples':'partial'},
      }});
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {detail:'Service Unavailable'}});
    if (url.origin !== 'https://audit.test') return route.abort();
    const file = url.pathname === '/login' || url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    return route.fulfill({path: path.join(build, file)});
  });
  const mobile = page.getByTestId('select-dashboard-section');
  const tabs = page.getByTestId('tabs-dashboard-sections');
  const narrowNavigation = width < 768 && !legacyNavigation;
  const navigation = narrowNavigation ? mobile : tabs;
  const areaSelected = async id => narrowNavigation
    ? (await mobile.inputValue()) === id
    : (await page.getByTestId('tab-' + id).getAttribute('aria-selected')) === 'true';
  async function checkDialogKeyboard() {
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const steps = await dialog.locator('button, a[href], input, select, textarea, summary, [tabindex="0"]').count() + 2;
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let i = 0; i < steps; i++) {
        await page.keyboard.press(key);
        const focus = await dialog.evaluate(el => {
          const active = document.activeElement;
          if (!el.contains(active) || active.closest('[aria-hidden="true"],[inert]')) return { ok:false, outside:true };
          const style = getComputedStyle(active);
          const hasIndicator = style.outlineStyle !== 'none' || style.boxShadow !== 'none';
          const rect = active.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return {ok:hasIndicator && active.contains(hit), hasIndicator, rect:rect.toJSON(), hit:hit?.outerHTML.slice(0, 180), active:active.outerHTML.slice(0, 90)};
        });
        if (!focus.ok) {
          errors.push('Diálogo perdeu foco visível em ' + key + ' · ' + JSON.stringify(focus));
          break;
        }
      }
    }
  }
  try {
    await page.goto('https://audit.test/');
    if (area === 'login') {
      await page.locator('#email').waitFor();
      if (width === 375) {
        await page.locator('button[type=submit]').click();
        await page.locator('#login-error').waitFor();
        if (!await page.locator('#email').evaluate(el => el === document.activeElement)) errors.push('Foco fora do e-mail');
      }
    } else {
      if (!real) await page.getByRole('button', {name: 'Abrir demonstração'}).click();
      await navigation.waitFor();
      if (area !== 'overview') {
        if (narrowNavigation) await mobile.selectOption(area);
        else await page.getByTestId('tab-' + area).click();
      }
      if (!await areaSelected(area)) errors.push('Área inicial diferente');
      if (name === '11-processing') await page.getByTestId('button-period-7d').click();
      if (name === '14-api-error') await page.locator('[role=alert]').first().waitFor({state:'attached'});
      if (name === '16-empty') {
        await page.getByTestId('button-period-custom').click();
        await page.locator('input[type=date]').nth(0).fill('2026-12-01');
        await page.locator('input[type=date]').nth(1).fill('2026-12-02');
        await page.getByRole('button',{name:/Aplicar/}).click();
      }
      if (name === '17-stale') {
        await page.waitForFunction(()=>document.body.innerText.includes('99,96%') || document.body.innerText.includes('100,0%'));
        await page.clock.fastForward(31000);
      }
      if (name === '19-preview') {
        await page.locator('summary').filter({hasText:'Exportar área'}).click();
        await page.getByRole('button',{name:'XLSX',exact:true}).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('table').waitFor();
        const preview = await dialog.innerText();
        if (!await dialog.getByRole('heading',{name:'Cloud SQL'}).count()) errors.push('Título divergente da aba');
        for (const label of ['Cache','consultas/s','2.418,125','15/12/2026, 14:59:00 UTC'])
          if (!preview.includes(label)) errors.push('Ausente na prévia ' + label);
        if (preview.includes('queries/sec')) errors.push('Unidade sem tradução');
      }
      if (name === '18-reload') {
        await page.getByTestId('button-period-7d').click();
        await page.reload();
        await page.getByTestId('tabs-dashboard-sections').waitFor();
        if (!await page.locator('[data-testid=tab-processing][aria-selected=true]').count() ||
            !await page.locator('[data-testid=button-period-7d][aria-pressed=true]').count()) errors.push('Recarga perdeu aba ou período');
      }
      if (name.endsWith('calendar')) await page.getByTestId('button-period-custom').click();
      if (name.endsWith('detail')) await page.getByTestId('button-metric-qps').click();
      if (name.endsWith('table') && !await page.getByTestId('metric-series-panel').count()) errors.push('Sem tabela equivalente');
      else if (name.endsWith('table')) {
        await page.locator('summary').filter({hasText:'Ver amostras em tabela'}).first().click();
        await page.getByTestId('metric-series-panel').locator('table').first().waitFor();
      }
      if (name.endsWith('calendar') || name.endsWith('detail')) await page.getByRole('dialog').waitFor();
    }
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(350);
    const text = await page.locator('body').innerText();
    if (name === '15-partial') {
      for (const label of ['Coleta parcial','1 de 3','99,96%','Cloud SQL','Cache','Faturamento indisponível','15/12/2026, 14:59:00 UTC']) {
        if (!text.includes(label)) errors.push('Ausente ' + label);
      }
    }
    if (name === '16-empty' && (!text.includes('Sem cobertura') || !text.includes('Sem amostras neste intervalo') || !page.url().includes('periodo=custom'))) errors.push('Intervalo vazio sem explicação ou recusado');
    if (name === '17-stale' && (!text.includes('Dados desatualizados') || !text.includes('99,96%') || requests < 2)) errors.push('Última leitura ou aviso ausente');
    if (/\bmock\b|Service Unavailable|\bJobs\b|\bworker\b/.test(text)) errors.push('Termos técnicos em inglês');
    if (area === 'cloud' && !text.includes('68,4%')) errors.push('Decimal fora do padrão pt-BR');
    if (!real && area === 'database' && !text.includes('2.418')) errors.push('Milhar fora do padrão pt-BR');
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) errors.push('Rolagem horizontal');
    if (area !== 'login') {
      const navigationSize = await navigation.evaluate(el => ({
        width:el.clientWidth, scrollWidth:el.scrollWidth, height:el.getBoundingClientRect().height,
      }));
      notes.push({navigation:navigationSize});
      if (navigationSize.scrollWidth > navigationSize.width) errors.push('Navegação excede a largura disponível');
      if (area === 'overview' && !name.endsWith('calendar')) {
        const health = await page.getByTestId('value-operational-health').boundingBox();
        const costs = await page.getByTestId('value-overview-cost').boundingBox();
        notes.push({healthY:health?.y, costsY:costs?.y});
        if (narrowNavigation && width === 320 && ((health?.y ?? Infinity) >= 460 || (costs?.y ?? Infinity) >= 820))
          errors.push('Indicadores prioritários deslocados na abertura estreita');
      }
      if (area === 'overview' && !real && !name.endsWith('calendar') && !text.includes('99,96%')) errors.push('Precisão de disponibilidade');
    }
    if (name === '11-processing' && !page.url().includes('periodo=7d')) errors.push('Período ausente da URL');
    await page.screenshot({path: path.join(out, name + '.png'), animations:'disabled', fullPage:true});
    await page.evaluate(axe.source);
    const {violations, incomplete, passes} = await page.evaluate(() => window.axe.run());
    if (usability) {
      const target = width < 768 ? mobile : page.getByTestId('tab-overview');
      await page.keyboard.press('Tab');
      await target.focus();
      const ratios = await target.evaluate(el => {
        const style = getComputedStyle(el);
        const context = document.createElement('canvas').getContext('2d');
        function luminance(color) {
          context.fillStyle = color;
          const hex = context.fillStyle;
          if (!/^#[0-9a-f]{6}$/i.test(hex)) throw Error('Cor inesperada: ' + hex);
          const rgb = hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
            .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
          return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
        }
        function ratio(foreground, background) {
          const a = luminance(foreground), b = luminance(background);
          return Number(((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toFixed(2));
        }
        const card = 'hsl(' + style.getPropertyValue('--card') + ')';
        const muted = 'hsl(' + style.getPropertyValue('--muted') + ')';
        const accent = 'hsl(' + style.getPropertyValue('--accent') + ')';
        return { visible:el.matches(':focus-visible') && style.outlineStyle === 'solid' && style.outlineWidth === '2px',
          focus:ratio(style.outlineColor, card), border:ratio('hsl(' + style.getPropertyValue('--input') + ')', card),
          labels:ratio('hsl(' + style.getPropertyValue('--muted-foreground') + ')', card),
          inactive:ratio('hsl(' + style.getPropertyValue('--muted-foreground') + ')', muted),
          alert:ratio('hsl(' + style.getPropertyValue('--danger') + ')', card),
          warning:ratio('hsl(' + style.getPropertyValue('--warning') + ')', card),
          estimate:ratio('hsl(' + style.getPropertyValue('--estimated') + ')', accent) };
      });
      notes.push({ratios});
      if (!ratios.visible || ratios.focus < 3 || ratios.border < 3 ||
          [ratios.labels, ratios.inactive, ratios.alert, ratios.warning, ratios.estimate].some(value => value < 4.5))
        errors.push('Contraste ou indicador de foco insuficiente');
      if (width < 768) {
        if (await mobile.locator('option').count() !== 8 || await tabs.isVisible()) errors.push('Navegação móvel incompleta');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        if (!await areaSelected('qdrant')) errors.push('Seleção de área por teclado falhou');
        await page.goBack();
        await navigation.waitFor();
        if (!await areaSelected('overview')) errors.push('Histórico perdeu a área');
      } else {
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Enter');
        if (!await areaSelected('qdrant')) errors.push('Seleção de aba por teclado falhou');
        await page.getByTestId('tab-overview').click();
      }
      await page.getByRole('button', {name:'Detalhes do SLA'}).click();
      const modal = page.getByRole('dialog');
      await modal.locator('.apexcharts-yaxis-label').first().waitFor();
      const plotContrast = await modal.locator('.apexcharts-yaxis-label').first().evaluate(el => {
        const canvas = document.createElement('canvas').getContext('2d');
        function luminance(color) {
          canvas.fillStyle = color;
          const rgb = canvas.fillStyle.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
            .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
          return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
        }
        const a = luminance(getComputedStyle(el).fill);
        const b = luminance(getComputedStyle(el.closest('[role="dialog"]')).backgroundColor);
        return Number(((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toFixed(2));
      });
      const modalAxe = await page.evaluate(() => window.axe.run());
      notes.push({plotContrast, dialogViolations:modalAxe.violations.map(v => v.id),
        dialogIncomplete:modalAxe.incomplete.map(v => v.id)});
      if (plotContrast < 4.5 || !Number.isFinite(plotContrast)) errors.push('Contraste dos rótulos do gráfico');
      if (modalAxe.violations.length) errors.push('Violações axe-core no detalhe');
      await checkDialogKeyboard();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({state:'hidden'});
      const returnTarget = width < 768 ? mobile : page.getByTestId('tab-sla');
      if (!await returnTarget.evaluate(el => el === document.activeElement)) errors.push('Foco perdeu a navegação após fechar SLA');
    }
    if (!legacyNavigation && ['05-calendar','08-detail','19-preview'].includes(name)) await checkDialogKeyboard();
    if (name === '19-preview' || name === '05-calendar') {
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({state:'hidden'});
      const trigger = name === '05-calendar' ? page.getByTestId('button-period-custom')
        : page.locator('summary').filter({hasText:'Exportar área'});
      if (!await trigger.evaluate(el => el === document.activeElement)) errors.push('Foco não retornou ao acionador');
    }
    if (name === '08-detail') {
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({state:'hidden'});
      if (!await page.getByTestId('button-metric-qps').evaluate(el => el === document.activeElement)) errors.push('Foco não retornou ao cartão');
    }
    return {name,width,errors,notes,passes:passes.length,incomplete:incomplete.map(i=>i.id),
      violations: violations.map(({id,impact,nodes}) => ({id,impact,nodes:nodes.map(n=>({target:n.target,reason:n.failureSummary}))}))};
  } catch(error) {
    errors.push(error.message);
    return {name,width,errors,violations:[]};
  } finally { await page.close(); }
}

(async () => {
  fs.mkdirSync(out,{recursive:true});
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
  const results = [];
  try {
    const batchSize = 3;
    for (let index = 0; index < scenarios.length; index += batchSize) {
      const batch = await Promise.all(scenarios.slice(index, index + batchSize).map(scenario => run(browser, scenario)));
      for (const r of batch) {
        console.log(r.name,r.errors.join(' ').slice(0,130),r.violations.map(v=>v.id+'='+v.nodes.length).join(' '));
        results.push(r);
      }
    }
    fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({chromium:browser.version(),playwright:require('playwright/package.json').version,axe:axe.version,results},null,2));
    if (results.some(r=>r.errors.length || r.violations.length)) process.exitCode = 1;
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
