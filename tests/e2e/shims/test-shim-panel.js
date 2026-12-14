// SOLO PARA TESTS. El panel se abre en una ventana aparte, así que "la pestaña activa"
// se redirige a la pestaña de la clase de prueba (la que tiene /curso/ en la URL).
(() => {
  const origQuery = chrome.tabs.query.bind(chrome.tabs);
  chrome.tabs.query = async (q) => {
    if (q && q.active && q.currentWindow) {
      const all = await origQuery({});
      const t = all.find((x) => /\/curso\//.test(x.url || ""));
      return t ? [t] : [];
    }
    return origQuery(q);
  };
})();
