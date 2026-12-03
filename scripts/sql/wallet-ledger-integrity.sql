-- Scoped wallet credit: serialize retries and never swallow ledger insertion failures.
create or replace function public.oyi_credit_home_wallet(p_wallet_id uuid,p_user_id uuid,p_amount numeric,p_reason text default 'manual_credit',p_currency text default 'NGN',p_reference text default null,p_type text default 'credit')
returns jsonb language plpgsql security invoker set search_path to pg_catalog,public as $fn$
declare
 w public.wallets%rowtype;
 t public.wallet_transactions%rowtype;
 provider_tx public.wallet_transactions%rowtype;
 ref text := nullif(trim(p_reference),'');
 meta jsonb;
begin
 if p_amount is null or p_amount <= 0 or p_amount::text in ('NaN','Infinity','-Infinity') then return jsonb_build_object('ok',false,'code','invalid_amount'); end if;
 if ref is null then return jsonb_build_object('ok',false,'code','reference_required'); end if;
 select * into w from public.wallets where id=p_wallet_id and user_id=p_user_id for update;
 if not found then return jsonb_build_object('ok',false,'code','wallet_not_found'); end if;
 if upper(w.currency) is distinct from upper(p_currency) then return jsonb_build_object('ok',false,'code','currency_mismatch'); end if;
 select * into t from public.wallet_transactions where wallet_id=w.id and reference=ref;
 if found then
  if t.amount is distinct from p_amount or t.direction is distinct from 'credit' or t.type is distinct from p_type or t.status is distinct from 'completed' then return jsonb_build_object('ok',false,'code','reference_conflict'); end if;
  return jsonb_build_object('ok',true,'code','ok','applied',false,'wallet_id',w.id,'balance',w.balance,'transaction_id',t.id,'reference',ref);
 end if;
 if w.is_frozen then return jsonb_build_object('ok',false,'code','wallet_frozen'); end if;
 meta := jsonb_build_object('reason',p_reason,'currency',p_currency,'direction','credit');
 if p_type='funding' and p_reason='funding' then
  if left(ref,8) <> 'funding_' then return jsonb_build_object('ok',false,'code','funding_reference_required'); end if;
  select * into provider_tx from public.wallet_transactions where wallet_id=w.id and reference=substring(ref from 9) for update;
  if not found or provider_tx.amount is distinct from p_amount or provider_tx.type is distinct from 'funding' or provider_tx.status is distinct from 'crediting' or provider_tx.metadata->>'provider' is distinct from 'paystack' then return jsonb_build_object('ok',false,'code','funding_evidence_missing'); end if;
  meta := meta || jsonb_build_object('ledger_role','accounting_shadow','canonical_transaction_id',provider_tx.id);
 end if;
 insert into public.wallet_transactions(wallet_id,wallet_account_id,user_id,estate_id,home_id,membership_id,direction,type,amount,reference,status,metadata,updated_at)
 values(w.id,w.id,p_user_id,w.estate_id,w.home_id,w.membership_id,'credit',p_type,p_amount,ref,'completed',meta,now()) returning * into t;
 update public.wallets set balance=balance+p_amount,updated_at=now() where id=w.id returning * into w;
 return jsonb_build_object('ok',true,'code','ok','applied',true,'wallet_id',w.id,'balance',w.balance,'transaction_id',t.id,'reference',ref);
end;
$fn$;
revoke execute on function public.oyi_credit_home_wallet(uuid,uuid,numeric,text,text,text,text) from public,anon,authenticated;
grant execute on function public.oyi_credit_home_wallet(uuid,uuid,numeric,text,text,text,text) to service_role;
-- Match exact provider reference, wallet, direction, amount and completed status; preserve originals.
update public.wallet_transactions a set metadata=coalesce(a.metadata,'{}'::jsonb)||jsonb_build_object('ledger_role','accounting_shadow','canonical_transaction_id',b.id)
from public.wallet_transactions b
where a.wallet_id=b.wallet_id and a.reference='funding_'||b.reference and a.amount=b.amount and a.type='funding' and b.type='funding' and a.direction='credit' and b.direction='credit' and a.status='completed' and b.status='completed' and a.metadata->>'reason'='funding' and b.metadata->>'provider'='paystack' and b.metadata->>'provider_reference'=b.reference and a.metadata->>'ledger_role' is null;
