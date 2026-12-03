-- freee連携で月次の請求書・発注書を作るためのテーブル。
-- 既存のテーブルは列の追加だけにとどめ、既存の画面が読む列は変えない。

-- freee上の宛先（問屋・メーカー）。問屋は入金期日の設定を持つ。
create table if not exists public.billing_partners (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('wholesaler', 'maker')),
  name text not null,
  freee_partner_id bigint,
  freee_partner_name text not null default '',
  -- 入金期日: 締め月から何か月後の何日か。31 は月末を表す。
  payment_month_offset int check (payment_month_offset is null or payment_month_offset between 0 and 12),
  payment_day int check (payment_day is null or payment_day between 1 and 31),
  -- 返品伝票を自動で読み取る形式。null なら手入力のみ。
  return_slip_format text check (return_slip_format is null or return_slip_format in ('oyama')),
  -- 最終営業日の自動作成の対象にするか。過去月の照合が済んだ宛先から有効にする。
  auto_create_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists billing_partners_kind_freee_partner_key
  on public.billing_partners (kind, freee_partner_id)
  where freee_partner_id is not null;

create trigger set_billing_partners_updated_at
before update on public.billing_partners
for each row execute function public.set_updated_at();

-- 卸先はクライアントごとに登録されているので、同じ問屋を1枚の請求書にまとめるための紐づけを持つ。
alter table public.suppliers
  add column if not exists billing_partner_id uuid references public.billing_partners(id) on delete set null,
  add column if not exists billing_mode text not null default 'unset'
    check (billing_mode in ('unset', 'invoice', 'excluded'));

create index if not exists suppliers_billing_partner_id_idx
  on public.suppliers (billing_partner_id);

-- メーカー宛の発注書・最低手数料請求の宛先と、最低手数料を適用する月の範囲。
alter table public.clients
  add column if not exists billing_partner_id uuid references public.billing_partners(id) on delete set null,
  add column if not exists minimum_fee_start_month text
    check (minimum_fee_start_month is null or minimum_fee_start_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  add column if not exists minimum_fee_end_month text
    check (minimum_fee_end_month is null or minimum_fee_end_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

alter table public.clients
  drop constraint if exists clients_minimum_fee_month_order;

alter table public.clients
  add constraint clients_minimum_fee_month_order check (
    minimum_fee_start_month is null
    or minimum_fee_end_month is null
    or minimum_fee_start_month <= minimum_fee_end_month
  );

-- 返品伝票。1枚の伝票は問屋のもので、行ごとにメーカー（クライアント）が決まる。
create table if not exists public.returns (
  id uuid primary key default gen_random_uuid(),
  billing_partner_id uuid not null references public.billing_partners(id) on delete restrict,
  slip_no text not null,
  slip_date date not null,
  source text not null check (source in ('ocr', 'manual')),
  source_file_name text not null default '',
  source_file_path text,
  source_page int,
  memo text not null default '',
  registered_by_name text not null default '',
  created_at timestamptz not null default now(),
  unique (billing_partner_id, slip_no)
);

create index if not exists returns_slip_date_idx
  on public.returns (slip_date);

create table if not exists public.return_lines (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.returns(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete restrict,
  line_no int not null check (line_no > 0),
  jan text not null,
  -- 返品された数（正の数）。帳票ではマイナスの行として載せる。
  qty int not null check (qty > 0),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  amount bigint not null check (amount >= 0),
  -- 登録時点の商品マスタとクライアント設定の控え。後から商品マスタが変わっても帳票の金額を動かさない。
  tax_rate_snapshot numeric(5, 4) not null,
  retail_price_snapshot numeric(12, 2) not null,
  fbp_fee_rate_snapshot numeric(5, 4) not null,
  master_wholesale_price_snapshot numeric(12, 2),
  created_at timestamptz not null default now(),
  unique (return_id, line_no),
  foreign key (client_id, jan) references public.products(client_id, jan) on delete restrict
);

create index if not exists return_lines_client_id_idx
  on public.return_lines (client_id);

-- freeeの接続情報。トークンはアプリ側で暗号化してから保存する。
create table if not exists public.freee_connections (
  company_id bigint primary key,
  access_token_enc text not null,
  refresh_token_enc text not null,
  expires_at timestamptz not null,
  -- 複数の処理が同時にトークンを更新しないための一時的なロック。
  refresh_lock_token uuid,
  refresh_lock_until timestamptz,
  connected_by_name text not null default '',
  last_refreshed_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger set_freee_connections_updated_at
before update on public.freee_connections
for each row execute function public.set_updated_at();

-- freeeに作った帳票の記録。月×種別×宛先（＋メーカー）で1行。
create table if not exists public.billing_documents (
  id uuid primary key default gen_random_uuid(),
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  kind text not null check (kind in ('wholesaler_invoice', 'maker_purchase_order', 'minimum_fee_invoice')),
  billing_partner_id uuid not null references public.billing_partners(id) on delete restrict,
  client_id uuid references public.clients(id) on delete restrict,
  state text not null default 'none' check (state in ('none', 'in_progress', 'synced', 'cancelled', 'error')),
  -- 同じ帳票を2つの処理が同時に作らないための印。
  attempt_token uuid,
  attempt_started_at timestamptz,
  freee_document_id bigint,
  freee_document_number text,
  freee_report_url text,
  freee_sending_status text,
  freee_cancel_status text,
  -- 最後にfreeeへ送った内容。現在の計算と比べて差分の有無を判定する。
  synced_fingerprint text,
  synced_payload jsonb,
  synced_totals jsonb,
  synced_at timestamptz,
  -- 送付済みの帳票を後から更新した日時（再送付が必要なことを知らせるため）。
  updated_after_sent_at timestamptz,
  -- 取消して作り直した場合の、以前のfreee帳票IDの履歴。
  superseded jsonb not null default '[]'::jsonb,
  last_error text,
  updated_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists billing_documents_target_key
  on public.billing_documents (
    month,
    kind,
    billing_partner_id,
    coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

create trigger set_billing_documents_updated_at
before update on public.billing_documents
for each row execute function public.set_updated_at();

-- 自動作成・手動作成の実行記録。
create table if not exists public.billing_runs (
  id uuid primary key default gen_random_uuid(),
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  trigger_type text not null check (trigger_type in ('auto', 'manual')),
  status text not null default 'running' check (status in ('running', 'completed', 'partial', 'failed')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  actor_name text not null default '',
  summary jsonb not null default '{}'::jsonb
);

create index if not exists billing_runs_month_started_at_idx
  on public.billing_runs (month, started_at desc);

-- 会社の休業日（年末年始など）。最終営業日の判定で土日祝に加えて除外する。
create table if not exists public.company_holidays (
  holiday_date date primary key,
  name text not null default '',
  created_at timestamptz not null default now()
);

-- すべて service role（サーバー側）からだけ読み書きする。
-- return_lines 以外は client_id を持たないので、ポリシーを作らず RLS で外部からのアクセスを閉じる。
alter table public.billing_partners enable row level security;
alter table public.returns enable row level security;
alter table public.return_lines enable row level security;
alter table public.freee_connections enable row level security;
alter table public.billing_documents enable row level security;
alter table public.billing_runs enable row level security;
alter table public.company_holidays enable row level security;

create policy "return lines are scoped by client"
on public.return_lines
for all
using (client_id = public.current_client_id())
with check (client_id = public.current_client_id());

grant all on table public.billing_partners to service_role;
grant all on table public.returns to service_role;
grant all on table public.return_lines to service_role;
grant all on table public.freee_connections to service_role;
grant all on table public.billing_documents to service_role;
grant all on table public.billing_runs to service_role;
grant all on table public.company_holidays to service_role;

-- 返品伝票の原本（スキャンPDFや写真）。
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'return-slips',
  'return-slips',
  false,
  52428800,
  array['application/pdf', 'image/jpeg', 'image/png']::text[]
)
on conflict (id) do nothing;
