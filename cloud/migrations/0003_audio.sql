-- Audio del resumen (WAV creado con Gemini en la extensión), guardado en partes de 1 MB como máximo
-- porque D1 no admite filas de más de 2 MB. La fila de «audio» se escribe al final: si existe, las partes están completas.
CREATE TABLE IF NOT EXISTS audio (
  id TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  part_size INTEGER NOT NULL,
  type TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS audio_parts (
  id TEXT NOT NULL,
  n INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (id, n)
);
