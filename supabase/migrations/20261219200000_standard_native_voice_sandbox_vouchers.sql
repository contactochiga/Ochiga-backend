-- Manually staged, one-test-only sandbox authorization. Nothing provisioned
-- by this migration; only a service-role RPC may consume exact approvals.
create table public.native_voice_sandbox_vouchers (
  digest text primary key check (digest ~ '^[a-f0-9]{64}$'),
  thread_id uuid not null, estate_id uuid not null, home_id uuid not null,
  facility_actor_id uuid not null, resident_actor_id uuid not null, installation_id uuid not null,
  approved_at timestamptz not null default now(), expires_at timestamptz not null,
  consumed_at timestamptz,
  check (expires_at > approved_at and expires_at <= approved_at + interval '10 minutes'),
  check (facility_actor_id <> resident_actor_id)
);
alter table public.native_voice_sandbox_vouchers enable row level security;
revoke all on table public.native_voice_sandbox_vouchers from public, anon, authenticated, service_role;

create function public.consume_native_voice_sandbox_voucher(
  p_digest text, p_thread_id uuid, p_estate_id uuid, p_home_id uuid,
  p_facility_actor_id uuid, p_resident_actor_id uuid, p_installation_id uuid
) returns boolean language plpgsql security definer set search_path = pg_catalog
as $$
declare consumed boolean;
begin
  update public.native_voice_sandbox_vouchers
  set consumed_at = clock_timestamp()
  where digest = p_digest and thread_id = p_thread_id and estate_id = p_estate_id
    and home_id = p_home_id and facility_actor_id = p_facility_actor_id
    and resident_actor_id = p_resident_actor_id and installation_id = p_installation_id
    and consumed_at is null and approved_at <= clock_timestamp() and expires_at > clock_timestamp()
  returning true into consumed;
  return coalesce(consumed,false);
end;
$$;
revoke all on function public.consume_native_voice_sandbox_voucher(text, uuid, uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.consume_native_voice_sandbox_voucher(text, uuid, uuid, uuid, uuid, uuid, uuid) to service_role;
