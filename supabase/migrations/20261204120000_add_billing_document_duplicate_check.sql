-- 手で作った帳票との二重作成を防ぐための記録。
-- アプリは帳票を作る前に、freeeで同じ取引先の帳票を探す。アプリの印が無い帳票（人がfreeeの画面で
-- 作ったもの）が対象月のあたりにあれば、作成を止めて、見つけた帳票をこの列に残す。
-- 人が画面で「二重ではない」と確かめて作成したときは、その日時と名前を残す。

alter table public.billing_documents
  add column if not exists suspected_duplicates jsonb,
  add column if not exists duplicate_acknowledged_at timestamptz,
  add column if not exists duplicate_acknowledged_by_name text;

comment on column public.billing_documents.suspected_duplicates is
  '作成の前にfreeeで見つかった、二重かもしれない帳票の一覧（番号・日付・金額）。';
comment on column public.billing_documents.duplicate_acknowledged_at is
  '二重かもしれない帳票があると分かったうえで、人が作成を指示した日時。';
comment on column public.billing_documents.duplicate_acknowledged_by_name is
  '二重かもしれない帳票があると分かったうえで、作成を指示した人の名前。';
