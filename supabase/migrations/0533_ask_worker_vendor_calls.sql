set local lock_timeout = '3s';
set local statement_timeout = '30s';

grant insert (workspace_id, vendor, endpoint, feature, model_requested, model, vendor_request_id, status,
              input_tokens, output_tokens, cost_usd, cost_source, meta, billed_to, action_id, action_kind)
  on vendor_calls to cvl_ask_worker;
grant update (answer) on ask_turns to cvl_ask_worker;

comment on role cvl_ask_worker is
  'ask-worker (Railway), 0529 / CVL-644 + 0533 / CVL-646. By column: ask_steps select/insert/update of the runner columns (reads input, never output, visible or outcome); ask_turns select (id, run_state), update (run_state, status, run_error, answer); vendor_calls insert of the recorded-call columns (never select). Nothing else. Connection limit 4, statement_timeout 8s, idle_in_transaction_session_timeout 15s. Password set out of band by the Orchestrator.';
