'use strict';
const assert = require('node:assert/strict'),
  { Client } = require('pg');
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const client = new Client({ connectionString: url, application_name: 'runtime-privilege-test' });
async function denied(sql) {
  try {
    await client.query(sql);
    throw new Error(`Unexpectedly allowed: ${sql}`);
  } catch (e) {
    if (e.message.startsWith('Unexpectedly allowed')) throw e;
    assert(['42501', '42P01'].includes(e.code), `Expected privilege denial for ${sql}, got ${e.code}: ${e.message}`);
  }
}
(async () => {
  await client.connect();
  const role = (await client.query('select current_user u')).rows[0].u;
  assert.equal(role, 'scanscore_runtime');
  const schema = (await client.query('select current_schema() s')).rows[0].s;
  assert.equal(schema, 'public', 'runtime queries must resolve the public schema');
  const checks = (
    await client.query(`select
 has_database_privilege(current_user,'scanscore','CONNECT') connect,
 has_schema_privilege(current_user,'public','USAGE') usage,
 has_schema_privilege(current_user,'public','CREATE') create_schema,
 has_table_privilege(current_user,'rooms','SELECT') select_rooms,
 has_table_privilege(current_user,'rooms','INSERT') insert_rooms,
 has_table_privilege(current_user,'rooms','UPDATE') update_rooms,
 has_table_privilege(current_user,'rooms','DELETE') delete_rooms,
 has_table_privilege(current_user,'rooms','TRUNCATE') truncate_rooms,
 has_table_privilege(current_user,'rooms','REFERENCES') references_rooms,
 has_table_privilege(current_user,'rooms','TRIGGER') trigger_rooms,
 has_table_privilege(current_user,'audit_events','INSERT') insert_audit,
 has_table_privilege(current_user,'audit_events','SELECT') select_audit,
 has_table_privilege(current_user,'audit_events','UPDATE') update_audit,
 has_table_privilege(current_user,'audit_events','DELETE') delete_audit,
 has_table_privilege(current_user,'game_questions','UPDATE') update_game_questions,
 has_table_privilege(current_user,'game_questions','DELETE') delete_game_questions,
 has_table_privilege(current_user,'quiz_questions','UPDATE') update_quiz_questions,
 has_table_privilege(current_user,'question_winners','UPDATE') update_winners,
 has_table_privilege(current_user,'game_scans','UPDATE') update_scans,
 has_table_privilege(current_user,'game_scans','DELETE') delete_scans,
 has_table_privilege(current_user,'question_exclusions','SELECT') select_exclusions,
 has_table_privilege(current_user,'question_exclusions','INSERT') insert_exclusions,
 has_table_privilege(current_user,'question_exclusions','DELETE') delete_exclusions,
 has_table_privilege(current_user,'question_exclusions','UPDATE') update_exclusions,
 has_table_privilege(current_user,'socket_tickets','UPDATE') update_tickets,
 has_table_privilege(current_user,'display_pairings','SELECT') select_pairings,
 has_table_privilege(current_user,'display_pairings','INSERT') insert_pairings,
 has_table_privilege(current_user,'display_pairings','UPDATE') update_pairings,
 has_table_privilege(current_user,'display_pairings','DELETE') delete_pairings,
 has_table_privilege(current_user,'display_requests','SELECT') select_requests,
 has_table_privilege(current_user,'display_requests','INSERT') insert_requests,
 has_table_privilege(current_user,'display_requests','DELETE') delete_requests,
 has_column_privilege(current_user,'display_requests','room_id','UPDATE') approve_requests,
 has_table_privilege(current_user,'display_requests','UPDATE') update_requests,
 has_column_privilege(current_user,'display_requests','claim_hash','UPDATE') update_request_secrets,
 has_table_privilege(current_user,'answer_reveals','SELECT') select_reveals,
 has_table_privilege(current_user,'answer_reveals','INSERT') insert_reveals,
 has_table_privilege(current_user,'answer_reveals','UPDATE') update_reveals,
 has_table_privilege(current_user,'answer_reveals','DELETE') delete_reveals,
 has_table_privilege(current_user,'rounds','SELECT') select_rounds,
 has_table_privilege(current_user,'score_events','SELECT') select_score_events`)
  ).rows[0];
  for (const k of [
    'connect',
    'usage',
    'select_rooms',
    'insert_rooms',
    'update_rooms',
    'insert_audit',
    'select_pairings',
    'insert_pairings',
    'delete_pairings',
    'select_requests',
    'insert_requests',
    'delete_requests',
    'approve_requests',
    'select_reveals',
    'insert_reveals',
    'delete_reveals',
    'select_exclusions',
    'insert_exclusions',
    'delete_exclusions'
  ])
    assert.equal(checks[k], true, `${k} should be true`);
  for (const k of [
    'create_schema',
    'truncate_rooms',
    'references_rooms',
    'trigger_rooms',
    'delete_rooms',
    'select_audit',
    'update_audit',
    'delete_audit',
    'update_game_questions',
    'delete_game_questions',
    'update_quiz_questions',
    'update_winners',
    'update_scans',
    'delete_scans',
    'update_exclusions',
    'update_tickets',
    'update_pairings',
    'update_requests',
    'update_request_secrets',
    'update_reveals',
    'select_rounds',
    'select_score_events'
  ])
    assert.equal(checks[k], false, `${k} should be false`);
  await client.query('BEGIN');
  await client.query(
    "INSERT INTO audit_events(severity,event_type,outcome,correlation_id,metadata) VALUES('info','runtime_privilege_test','ok',gen_random_uuid(),'{}')"
  );
  await client.query('ROLLBACK');
  await denied('CREATE TABLE runtime_forbidden(id integer)');
  await denied('TRUNCATE rooms');
  await denied('ALTER TABLE rooms ADD COLUMN runtime_forbidden integer');
  await denied('DROP TABLE rooms');
  await denied('SELECT * FROM audit_events');
  await denied("UPDATE audit_events SET outcome='tampered'");
  await denied('DELETE FROM audit_events');
  await denied('DELETE FROM rooms');
  await denied('SELECT * FROM rounds');
  const attrs = (
    await client.query(
      'select rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,rolconnlimit from pg_roles where rolname=current_user'
    )
  ).rows[0];
  for (const k of ['rolsuper', 'rolcreatedb', 'rolcreaterole', 'rolreplication', 'rolbypassrls'])
    assert.equal(attrs[k], false, `${k} should be false`);
  assert.equal(attrs.rolconnlimit, 20);
  console.log('Runtime privilege integration test passed');
})()
  .finally(() => client.end())
  .catch(e => {
    console.error(e);
    process.exit(1);
  });
