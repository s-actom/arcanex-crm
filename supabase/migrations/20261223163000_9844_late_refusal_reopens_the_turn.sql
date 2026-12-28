-- manifest: **An answer the channel accepts and refuses later reaches a person.** When a message of the AI fails after its turn ended, a trigger marks that turn to be closed again, two minutes later: the sweep then hands the conversation over, with one notice, unless somebody answered meanwhile. Nothing is sent to the customer. Writes rows only. Idempotent, mirrored in the baseline appendix.
-- 9844 - late refusal reopens the turn
create or replace function public.fn_late_refusal_reopens_the_turn()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- The ledger row of a message has its id. Refused while the turn was sending it, the row is not
  -- accepted yet and the turn itself deals with it.
  update job_queue j
     set payload = j.payload || jsonb_build_object(
           'recusa_tardia', new.conversation_id,
           -- A receipt can still confirm the delivery, and a person may resend at once.
           'fecho_pendente', now() + interval '2 minutes')
    from send_ledger l
   where l.id = new.id and l.organization_id = new.organization_id and l.status in ('accepted', 'queued')
     and j.id = l.job_id and j.organization_id = l.organization_id
     and (j.kind in ('inbound_turn', 'case_reply_turn', 'approved_reply')
       or (j.kind = 'followup_turn' and j.payload ? 'promised_at'));
  return null;
end;
$$;
revoke execute on function public.fn_late_refusal_reopens_the_turn() from public, anon, authenticated;

drop trigger if exists trg_late_refusal_reopens_the_turn on public.messages;
create trigger trg_late_refusal_reopens_the_turn after update of status on public.messages for each row
  when (new.status = 'failed' and old.status is distinct from 'failed' and new.direction = 'outbound'
    and new.sent_via = 'ai' and not coalesce(new.metadata ? 'aviso_de_escalacao', false))
  execute function public.fn_late_refusal_reopens_the_turn();
