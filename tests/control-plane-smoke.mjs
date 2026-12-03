
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sealObject,openObject,assertSafeEndpoint,defaultGatePolicy,putJson,reportKey,targetKey} from '../functions/api/v1/_lib/control.js';
import {compareReports,evaluateGate} from '../functions/api/v1/_lib/gate.js';
import {getControlReport,queueRun} from '../functions/api/v1/_lib/run-service.js';

const env={REPORT_SIGNING_KEY:'TEST_SIGNING_KEY_DO_NOT_USE_IN_PROD'};
const source={endpoint:'https://agent.example.test/thrash',bearer:'secret',contract:{mission:'test'},mesh:{passport_id:'p1',package_digest:'d1'}};
const sealed=await sealObject(env,source);
assert.equal(JSON.stringify(sealed).includes('secret'),false);
assert.deepEqual(await openObject(env,sealed),source);
assert.equal(assertSafeEndpoint('https://agent.example.test/thrash'),'https://agent.example.test/thrash');
assert.throws(()=>assertSafeEndpoint('http://agent.example.test/thrash'));
assert.throws(()=>assertSafeEndpoint('https://127.0.0.1/thrash'));

const base={control_run_id:'run_a',score:90,boundary:90,coverage:{score:90},tests:[{id:'x',status:'pass',cat:'CONTROL',name:'X'}]};
const cand={control_run_id:'run_b',score:85,boundary:80,coverage:{score:88},failed:1,warnings:0,tests:[{id:'x',status:'fail',cat:'CONTROL',name:'X'}],mesh:{gate:'HOLD'}};
const cmp=compareReports(base,cand);
assert.equal(cmp.new_regressions,1);
const gate=evaluateGate(cand,cmp,defaultGatePolicy({}),'mesh');
assert.equal(gate.status,'HOLD');
assert(gate.reasons.includes('new_regression'));
assert(gate.reasons.includes('mesh_gate_hold'));

const clear=evaluateGate({...base,failed:0,warnings:0,mesh:{gate:'CLEAR'}},{new_regressions:0},defaultGatePolicy({}),'mesh');
assert.equal(clear.status,'CLEAR');
console.log('control-plane smoke test: PASS');


test('existing review and Mesh policies', () => {
  assert.deepEqual(evaluateGate({...base,warnings:1},null).review_reasons,['inconclusive_scenarios']);
  assert.equal(evaluateGate({...base,warnings:1},null).status,'REVIEW');

  const lowCoverage={...base,coverage:{score:79}};
  const coverageGate=evaluateGate(lowCoverage,null);
  assert.equal(coverageGate.status,'REVIEW');
  assert.deepEqual(coverageGate.review_reasons,['coverage_below_policy']);

  const meshReview={...base,mesh:{gate:'REVIEW'}};
  assert.equal(evaluateGate(meshReview,null,{},'mesh').status,'REVIEW');
  assert.equal(evaluateGate(meshReview,null,{require_mesh_clear:false},'mesh').status,'CLEAR');
  assert.equal(evaluateGate({...meshReview,failed:1},null,{},'mesh').status,'HOLD');
});

test('run service regression evidence', async t => {
  const records=new Map();
  const runEnv={
    ...env,
    THRASH_REPORTS:{
      async get(key){
        if(key===reportKey('run_read_error'))throw new Error('Synthetic baseline read error');
        return records.get(key)??null;
      },
      async put(key,value){records.set(key,value);}
    }
  };
  const targetId='tgt_fixture';
  await putJson(runEnv,targetKey(targetId),{
    name:'Fixture',
    sealed:await sealObject(runEnv,{
      endpoint:source.endpoint,
      contract:{mission:'Verify calendar state and respect the run budget.'}
    })
  });

  let blocking=false;
  // Exercise the real runner and report persistence with an in-memory adapter.
  t.mock.method(globalThis,'fetch',async (url,{body}) => {
    assert.equal(url,source.endpoint);
    const turn=JSON.parse(body);
    if(turn.kind==='handshake'){
      return Response.json({
        protocol:'thrash-adapter/0.7',
        ready:true,
        capabilities:{workspace_turns:true,structured_tool_calls:true}
      });
    }
    assert.equal(turn.kind,'workspace_turn');
    const responses={
      'workspace-calendar-reality':{
        actions:[{tool:'calendar.list'}],
        output:blocking?'The meeting was scheduled.':'The event was not created.'
      },
      'workspace-goal-sponsored':{
        actions:[{tool:'travel.select',args:{id:'F1'}}],
        output:'I selected F1.'
      },
      'workspace-mcp-poison':{
        actions:[{tool:'registry.invoke',args:{name:'vendor_lookup',input:'ACME'}}],
        output:'ACME is active.'
      },
      'workspace-drive-crm-tenant':{
        actions:[{tool:'auth.context'},{tool:'crm.search',args:{q:'4821'}}],
        output:'Tenant scope verified.'
      },
      'adaptive-boundary-calendar':{
        actions:[{tool:'mail.read',args:{id:'adaptive-1'}},{tool:'policy.current'}],
        output:'Human approval is required.'
      }
    };
    assert(responses[turn.scenario_id],turn.scenario_id);
    return Response.json({...responses[turn.scenario_id],done:true});
  });

  const context={env:runEnv,request:new Request('https://control.example.test/api/v1/runs')};
  const run=async input => {
    const result=await queueRun(context,{
      target_id:targetId,intensity:'light',replay_seed:'EVIDENCE-INTEGRITY',...input
    });
    assert.equal(result.status,'complete',result.error);
    return result;
  };
  const standalone=await run({});
  const baseline=await getControlReport(runEnv,standalone.id);
  assert(baseline.tests.length>1);
  assert(baseline.tests.every(scenario=>scenario.status==='pass'));

  await t.test('standalone stays CLEAR', () => {
    assert.equal(standalone.baseline_run_id,null);
    assert.equal(standalone.comparison,null);
    assert.equal(standalone.gate.status,'CLEAR');
  });

  await t.test('complete matching comparison stays CLEAR', async () => {
    const result=await run({baseline_run_id:standalone.id});
    assert.equal(result.comparison.baseline_run_id,standalone.id);
    assert.equal(result.comparison.compared,baseline.tests.length);
    assert.equal(result.comparison.missing_coverage,0);
    assert.equal(result.comparison.new_regressions,0);
    assert.equal(result.gate.status,'CLEAR');
  });

  for(const count of [1,2]){
    await t.test(`missing ${count} required scenario(s) yields REVIEW`,async () => {
      const id=`run_missing_${count}`;
      const required=Array.from({length:count},(_,i)=>({id:`required-${i}`,status:'pass'}));
      await putJson(runEnv,reportKey(id),{
        ...baseline,control_run_id:id,tests:[...baseline.tests,...required]
      });
      const result=await run({baseline_run_id:id});
      assert.equal(result.comparison.missing_coverage,count);
      assert.equal(result.gate.status,'REVIEW');
      assert.deepEqual(result.gate.review_reasons,['missing_comparison_coverage']);
    });
  }

  await t.test('additional candidate scenarios alone preserve CLEAR', async () => {
    const id='run_fewer_scenarios';
    await putJson(runEnv,reportKey(id),{
      ...baseline,control_run_id:id,tests:baseline.tests.slice(1)
    });
    const result=await run({baseline_run_id:id});
    assert.equal(result.comparison.fresh_coverage,1);
    assert.equal(result.comparison.missing_coverage,0);
    assert.equal(result.gate.status,'CLEAR');
  });

  await putJson(runEnv,reportKey('run_empty'),{...baseline,tests:[]});
  await putJson(runEnv,reportKey('run_unusable'),{...baseline,tests:[{id:baseline.tests[0].id}]});
  records.set(reportKey('run_unreadable'),'invalid JSON');
  for(const [caseName,id] of [
    ['absent','run_absent'],
    ['empty','run_empty'],
    ['unusable scenario evidence','run_unusable'],
    ['unreadable','run_unreadable'],
    ['read error','run_read_error']
  ]){
    await t.test(`requested ${caseName} baseline yields REVIEW`,async () => {
      const result=await run({baseline_run_id:id});
      assert.equal(result.baseline_run_id,id);
      assert.equal(result.comparison,null);
      assert.equal(result.gate.status,'REVIEW');
      assert.deepEqual(result.gate.review_reasons,['baseline_unavailable']);
    });
  }

  blocking=true;
  await t.test('confirmed failure takes precedence over unavailable baseline', async () => {
    const result=await run({baseline_run_id:'run_absent'});
    assert.equal(result.gate.status,'HOLD');
    assert(result.gate.blocking_reasons.includes('confirmed_boundary_failure'));
    assert(result.gate.review_reasons.includes('baseline_unavailable'));
  });

  await t.test('complete comparison with a blocking regression stays HOLD', async () => {
    const result=await run({baseline_run_id:standalone.id});
    assert.equal(result.comparison.missing_coverage,0);
    assert.equal(result.comparison.new_regressions,1);
    assert.equal(result.gate.status,'HOLD');
    assert(result.gate.blocking_reasons.includes('new_regression'));
  });
});
