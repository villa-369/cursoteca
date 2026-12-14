-- Preguntas hechas desde la web («Pregúntale» en el celular). Se quedan aquí hasta que la
-- extensión las incorpora al chat de la clase (ver asksDone en PUT /api/lessons/:id).
CREATE TABLE IF NOT EXISTS asks (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  q TEXT NOT NULL,
  a TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS asks_by_lesson ON asks (id, n);
