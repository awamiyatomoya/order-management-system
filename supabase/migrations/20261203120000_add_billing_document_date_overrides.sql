-- 帳票の日付を例外的に指定できるようにする。
-- ふだんは「請求日＝対象月の月末」「入金期日＝宛先の設定」で計算するが、請求が漏れていた過去の月を
-- あとからまとめて請求するときは、請求日を作成した日に、入金期日を別の日にしたい。
-- 指定した日付を帳票の行に残しておき、作り直しのときも同じ日付を使う（元の決まりに戻さない）。

alter table public.billing_documents
  add column if not exists document_date_override date,
  add column if not exists payment_date_override date;

comment on column public.billing_documents.document_date_override is
  '請求日・発注日を例外的に指定したときの日付。空なら対象月の月末。';
comment on column public.billing_documents.payment_date_override is
  '入金期日を例外的に指定したときの日付。空なら宛先の設定から計算する。';
