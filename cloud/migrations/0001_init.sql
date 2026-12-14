-- Clases sincronizadas desde la extensión. «data» guarda la clase completa (JSON);
-- el resto de columnas sirve para listar «Mis clases» sin leer cada JSON.
CREATE TABLE IF NOT EXISTS lessons (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  title TEXT,
  course TEXT,
  module TEXT,
  module_order INTEGER,
  ord INTEGER,
  tldr TEXT,
  host TEXT,
  duration REAL,
  status TEXT,
  updated_at INTEGER
);

-- Capturas de pantalla de cada clase (JPEG en base64, como data URL).
CREATE TABLE IF NOT EXISTS frames (
  id TEXT NOT NULL,
  n INTEGER NOT NULL,
  t REAL,
  data TEXT NOT NULL,
  PRIMARY KEY (id, n)
);
