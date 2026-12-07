import { html, parseCookies, startServer, type TestServer } from './server';

/**
 * Mini „system biznesowy” do testów nagrywania i odtwarzania.
 * Strony są celowo różnorodne: dobre i złe praktyki (data-testid, etykiety,
 * dynamiczne id, klasy CSS-in-JS, ukryte checkboxy, iframe, popup).
 */

const LAYOUT_STYLE = `<style>
  .hidden-input { position: absolute; opacity: 0; width: 0; height: 0; }
  .fancy { display: inline-block; padding: 4px 8px; border: 1px solid #999; cursor: pointer; }
</style>`;

const customersPage = (saved: boolean) => `${LAYOUT_STYLE}
<h1>Klienci</h1>
${saved ? '<div role="status">Zapisano pomyślnie</div>' : ''}
<nav><a href="/customers/new">Dodaj klienta</a> <a href="/help" target="_blank">Pomoc</a></nav>
<table>
  <thead><tr><th>Nazwa</th><th>Akcje</th></tr></thead>
  <tbody>
    <tr><td>Alfa sp. z o.o.</td><td><button type="button" class="edit">Edytuj</button></td></tr>
    <tr><td>Beta S.A.</td><td><button type="button" class="edit">Edytuj</button></td></tr>
  </tbody>
</table>
<button type="button" id="btn-48213" class="css-1x2y3z"><svg aria-hidden="true" width="12" height="12"><circle cx="6" cy="6" r="5"/></svg></button>
<div id="counter">0</div>
<script>
  document.getElementById('btn-48213').addEventListener('click', () => {
    const c = document.getElementById('counter'); c.textContent = String(Number(c.textContent) + 1);
  });
  for (const b of document.querySelectorAll('button.edit')) b.addEventListener('click', () => {
    document.title = 'Edycja: ' + b.closest('tr').cells[0].textContent;
  });
</script>`;

const newCustomerPage = `${LAYOUT_STYLE}
<h1>Nowy klient</h1>
<form id="customer-form" action="/customers/save" method="post">
  <p><label for="name">Nazwa klienta</label> <input id="name" name="customerName" type="text"></p>
  <p><input name="postal" placeholder="Kod pocztowy"></p>
  <p><label>Typ klienta
    <select name="type">
      <option value="">— wybierz —</option>
      <option value="b2b">Firma</option>
      <option value="b2c">Osoba prywatna</option>
    </select></label></p>
  <p><label><input type="checkbox" name="active"> Aktywny</label></p>
  <p>
    <input type="checkbox" id="vip" class="hidden-input">
    <label for="vip" class="fancy">Klient VIP</label>
  </p>
  <fieldset><legend>Płatność</legend>
    <label><input type="radio" name="pay" value="card"> Karta</label>
    <label><input type="radio" name="pay" value="transfer"> Przelew</label>
  </fieldset>
  <p><label for="notes">Uwagi</label><textarea id="notes" name="notes"></textarea></p>
  <p><label for="apikey">Hasło API</label><input id="apikey" type="password" name="apiPassword"></p>
  <p><label for="file">Załącznik</label><input id="file" type="file" name="attachment"></p>
  <p><label for="search">Szukaj</label><input id="search" type="search" name="q"></p>
  <button type="submit" data-testid="save-customer">Zapisz</button>
  <button type="button" onclick="document.getElementById('customer-form').reset()">Wyczyść</button>
</form>
<div id="result" role="status"></div>
<div id="search-result"></div>
<div id="file-result"></div>
<script>
  document.getElementById('file').addEventListener('change', (e) => {
    document.getElementById('file-result').textContent = 'Pliki: ' + [...e.target.files].map((f) => f.name + ' (' + f.size + ' B)').join(', ');
  });
  document.getElementById('customer-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('name').value;
    if (!name) { document.getElementById('result').textContent = 'Błąd: nazwa jest wymagana'; return; }
    document.getElementById('result').textContent = 'Zapisano pomyślnie: ' + name;
  });
  document.getElementById('search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('search-result').textContent = 'Wyniki dla: ' + e.target.value;
  });
</script>`;

const popupPage = `
<h1>Zgłoszenia</h1>
<button type="button" id="open">Otwórz podgląd</button>
<script>
  document.getElementById('open').addEventListener('click', () => window.open('/preview', '_blank', 'popup'));
</script>`;

const previewPage = `
<h1>Podgląd zgłoszenia</h1>
<button type="button" onclick="document.getElementById('st').textContent='Zatwierdzono'">Zatwierdź</button>
<p id="st"></p>`;

const framePage = `
<h1>Panel z ramką</h1>
<iframe title="Formularz osadzony" src="/customers/new" width="800" height="600"></iframe>`;

/** Treść ładowana asynchronicznie, przycisk aktywny z opóźnieniem, znikający komunikat. */
const asyncPage = `
<h1>Raport</h1>
<button type="button" id="load">Załaduj dane</button>
<button type="button" id="export" disabled>Eksportuj</button>
<div id="spinner" role="progressbar" hidden>Ładowanie…</div>
<ul id="rows"></ul>
<script>
  document.getElementById('load').addEventListener('click', () => {
    const spinner = document.getElementById('spinner');
    spinner.hidden = false;
    setTimeout(() => {
      spinner.hidden = true;
      for (const n of ['Pozycja A', 'Pozycja B', 'Pozycja C']) {
        const li = document.createElement('li'); li.textContent = n; document.getElementById('rows').appendChild(li);
      }
      const done = document.createElement('p'); done.setAttribute('data-testid', 'loaded'); done.textContent = 'Dane załadowane';
      document.body.appendChild(done);
      document.getElementById('export').disabled = false;
    }, 700);
  });
  document.getElementById('export').addEventListener('click', () => { location.href = '/customers?saved=1'; });
  console.error('Błąd testowy z konsoli');
</script>`;

/** Web Components (otwarty shadow DOM) i edytor contenteditable. */
const widgetsPage = `
<h1>Widżety</h1>
<customer-card></customer-card>
<div id="editor" contenteditable="true" role="textbox" aria-label="Notatka" aria-multiline="true" style="border:1px solid #999;min-height:40px"></div>
<p id="preview"></p>
<script>
  customElements.define('customer-card', class extends HTMLElement {
    constructor() {
      super();
      const root = this.attachShadow({ mode: 'open' });
      root.innerHTML = '<label>E-mail kontaktowy <input type="email" name="email"></label> <button type="button">Potwierdź</button> <span class="state"></span>';
      root.querySelector('button').addEventListener('click', () => {
        root.querySelector('.state').textContent = 'Potwierdzono: ' + root.querySelector('input').value;
      });
    }
  });
  document.getElementById('editor').addEventListener('input', (e) => { document.getElementById('preview').textContent = 'Podgląd: ' + e.target.innerText; });
</script>`;

const helpPage = '<h1>Pomoc</h1><p>Treść pomocy</p>';

const loginPage = `
<h1>Logowanie</h1>
<form method="post" action="/login">
  <label>Użytkownik <input name="user"></label>
  <label>Hasło <input type="password" name="pass"></label>
  <button>Zaloguj</button>
</form>`;

export async function startCrmApp(port = 0): Promise<TestServer> {
  return startServer(
    {
      '/': (_req, res) => {
        res.writeHead(302, { location: '/customers' });
        res.end();
      },
      '/customers': (_req, res, url) => html(res, customersPage(url.searchParams.get('saved') === '1')),
      '/customers/new': (_req, res) => html(res, newCustomerPage),
      '/tickets': (_req, res) => html(res, popupPage),
      '/preview': (_req, res) => html(res, previewPage),
      '/frame': (_req, res) => html(res, framePage),
      '/help': (_req, res) => html(res, helpPage),
      '/async': (_req, res) => html(res, asyncPage),
      '/widgets': (_req, res) => html(res, widgetsPage),
      '/login': (req, res) => {
        if (req.method === 'POST') {
          res.writeHead(302, { location: '/customers', 'set-cookie': 'SESSIONID=crm; Path=/; HttpOnly' });
          res.end();
          return;
        }
        html(res, loginPage);
      },
      '/whoami': (req, res) => html(res, `<pre id="who">${JSON.stringify(parseCookies(req))}</pre>`),
    },
    port,
  );
}
