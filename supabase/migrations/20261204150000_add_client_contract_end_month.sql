-- クライアントとの契約が終わった月。
-- 終了月を入れると、その月の締め作業（翌月に行う請求・振り込み）が済むころに、クライアントが
-- 画面の選択肢から出なくなる。受注や帳票の記録は消さない。最低保証金も終了月の分までで止まる。

alter table public.clients
  add column if not exists contract_end_month text
    check (contract_end_month is null or contract_end_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

comment on column public.clients.contract_end_month is
  '契約が終わった月（YYYY-MM）。null なら契約中。';
