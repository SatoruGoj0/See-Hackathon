-- Cache LLM-backed chat translations to avoid redundant API calls.
CREATE TABLE IF NOT EXISTS translation_cache (
  text_hash text NOT NULL,
  target_lang text NOT NULL CHECK (target_lang IN ('en', 'ka', 'ru')),
  source_lang text,
  translated_text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (text_hash, target_lang)
);
