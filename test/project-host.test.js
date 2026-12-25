import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply, Config } from '../host.js'
import { canvasThread } from '../src/thread.js'

test('project assistant thread preserves scope and excludes ordinary and private messages', () => {
  const user = text => ({type:'user/message',data:{content:[{type:'text', text}]}})
  const rows = canvasThread.apply([], user('[Project:cs] context\n谁负责发货？'))
  const next = canvasThread.apply(rows, {type:'assistant/message',data:{message:{content:[{type:'reasoning',text:'private'},{type:'text',text:'张三'}]}}})
  assert.deepEqual(canvasThread.stateSchema.parse(canvasThread.apply(next,user('普通消息'))), [
    {doc:'', project:'cs', question:'谁负责发货？', answer:'张三', done:true},
  ])
})

async function launch(root) {
  const tools = {}, skills = {}, stops = []
  let route
  await apply({
    sessionProjections: { register() {} },
    connection: { fetch: { register(config) { route = config } } },
    tools: { register(tool) { tools[tool.name] = tool.execute } },
    skills: { register(skill) { skills[skill.name] = skill } },
    inject([name], fn) { if (this[name]) fn(this) },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') stops.push(dispose) },
  }, {root})
  async function call(input) {
    const result = await route.fetch(new Request('https://example.invalid'+route.path, {
      method:'POST', headers:{'content-type':'application/json','x-dk-dsh-canvas':'1'},
      body:JSON.stringify({action:'project',input}),
    }))
    const data = await result.json()
    assert.equal(data.ok,true, data.error?.message)
    return data.result
  }
  return {tools, skills, call, async close() { for (const fn of stops.splice(0).reverse()) await fn() }}
}

test('Tools ↔ workbench: supplier update, approval, cross-session query, report and restart', async t => {
  const root = await mkdtemp(join(tmpdir(),'project-integration-'))
  let app = await launch(root)
  t.after(async () => { await app.close(); await rm(root,{recursive:true,force:true}) })
  assert.ok(app.skills['project-assistant'].content.includes('project_query'))
  assert.ok(app.skills['canvas-builder'])
  assert.ok(app.tools.canvas_list)
  const {project_write: write, project_query: query, project_collect: collect, project_report: report} = app.tools
  const create = async record => (await write({op:'create',record})).record
  const owner = await create({kind:'contact',title:'张三'})
  const {id:projectId} = await create({kind:'project',title:'长沙交付',members:[owner.id]})
  const {id:matterId} = await create({kind:'matter',projectId,title:'设备发货'})
  const message = {channel:'web',chatKey:'cs',senderId:'supplier',messageId:'receipt-1',projectId,text:'供应商反馈：预计周三发货，存在延期风险'}
  const receipt = await collect(message)
  assert.ok(receipt.recordId, JSON.stringify(receipt))
  const change = await create({kind:'change',projectId,matterId,title:'调整交付计划'})
  const approve = {op:'transition',id:change.id,version:change.version,status:'approved'}
  await assert.rejects(write({...approve,actor:'user'}),{code:'APPROVAL_REQUIRED'})
  assert.equal((await app.call(approve)).record.status,'approved')
  assert.equal((await query({id:change.id})).records[0].meta.lastEvent.type,'change.approved')
  const followup = await create({kind:'followup',projectId,matterId,ownerId:owner.id,title:'核实实际发货',due:'2027-01-06'})
  assert.equal((await query({id:followup.id,trace:true})).records[0].trace[0].actor,'agent')
  assert.equal((await report({op:'report',projectId,period:'week',persist:true})).record.kind,'report')
  assert.equal((await query({projectId,limit:2})).next,2)
  await app.close()
  app = await launch(root)
  assert.equal((await app.tools.project_collect(message)).duplicate,true)
  assert.equal((await app.tools.project_query({id:change.id})).records[0].status,'approved')
  assert.equal((await app.call({op:'snapshot',kind:'report'})).records.length,1)
  assert.deepEqual((await app.call({op:'channels'})).configured,[])
  assert.ok(Config['~standard'].validate({enableBotDelivery:'true'}).issues)
})
