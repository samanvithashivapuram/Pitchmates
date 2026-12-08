import { randomUUID } from 'node:crypto';
import { now, emailKey, validEmail } from './store.mjs';
import { draftPitch, must, plain } from './integrations.mjs';

export function makeBatchAgent({ get, all, run, tx, config, mailbox, dispatch, eventFor }) {
  const rows = id => all('SELECT position,company_id,company_name,subject,body,evidence,state FROM test_batch_items WHERE batch_id=? ORDER BY position',id);
  const owned = (id,eventId,user) => {
    const batch = get('SELECT * FROM test_batches WHERE id=? AND event_id=? AND owner=?',id,eventId,user.id);
    must(batch,404,'This batch is not available.');
    return batch;
  };
  const shape = batch => batch ? { ...batch, items:rows(batch.id), simulated:config.demo } : null;
  function updateBatch(id,state,error='') {
    run('UPDATE test_batches SET state=?,error=? WHERE id=?',state,error,id);
  }

  async function prepare(id,event,user,selected) {
    try {
      const materials=all('SELECT content FROM materials WHERE event_id=? ORDER BY created DESC LIMIT 6',event.id);
      for (let index=0; index<selected.length; index+=2) {
        await Promise.all(selected.slice(index,index+2).map(async (company,j) => {
          const position=index+j+1;
          const refs=all('SELECT * FROM refs WHERE company_id=? ORDER BY rowid',company.id);
          const draft=await draftPitch(config,{event,company,refs,user,materials});
          if (get('SELECT state FROM test_batches WHERE id=?',id)?.state !== 'preparing') return;
          run("UPDATE test_batch_items SET subject=?,body=?,evidence=?,state='ready' WHERE batch_id=? AND position=?",
            plain(draft.subject,160),plain(draft.body,12000),plain(draft.research,1500),id,position);
        }));
      }
      if (get('SELECT state FROM test_batches WHERE id=?',id)?.state === 'preparing') updateBatch(id,'review');
    } catch(error) {
      if (get('SELECT state FROM test_batches WHERE id=?',id)?.state === 'preparing') {
        updateBatch(id,'failed',plain(error.message,400) || 'Could not prepare all drafts. No email was sent.');
      }
    }
  }

  async function sendBatch(batch, connection, user) {
    const items=rows(batch.id);
    try {
      for (const item of items) {
        const currentRole=get('SELECT role FROM members WHERE event_id=? AND user_id=?',batch.event_id,user.id)?.role;
        must(currentRole && currentRole !== 'observer',403,'Your event access changed.');
        must(!eventFor(batch.event_id).paused,409,'Sending was paused.');
        must(connection.demo || connection.expires > Date.now()+30000,403,'Reconnect Gmail before starting another batch.');
        must(item.subject && item.body && !/[\r\n]/.test(item.subject) &&
          !/\[(event name|your name|insert here)\]/i.test(item.subject+item.body),400,'A draft needs review. The batch stopped.');
        run("UPDATE test_batch_items SET state='sending' WHERE batch_id=? AND position=?",batch.id,item.position);
        let provider;
        try {
          provider=await dispatch(connection,{
            sender:connection.email,recipient:batch.destination,
            subject:'[TEST '+item.position+'/'+items.length+'] '+item.subject,body:item.body,
          });
        } catch(error) {
          const rejected=error.code==='SEND_REJECTED';
          run('UPDATE test_batch_items SET state=? WHERE batch_id=? AND position=?',rejected?'failed':'check',batch.id,item.position);
          updateBatch(batch.id,rejected?'failed':'check',plain(error.message,400));
          return;
        }
        run("UPDATE test_batch_items SET state='sent',provider_id=? WHERE batch_id=? AND position=?",provider,batch.id,item.position);
      }
      updateBatch(batch.id,'sent');
    } catch(error) {
      const pending=get("SELECT 1 FROM test_batch_items WHERE batch_id=? AND state='sending'",batch.id);
      updateBatch(batch.id,pending?'check':'failed',plain(error.message,400)||'The batch stopped.');
    }
  }

  const queue = " FROM companies c LEFT JOIN sends s ON s.event_id=c.event_id AND s.company_id=c.id " +
    "WHERE c.event_id=? AND (c.owner=? OR (? AND c.owner IS NULL)) AND (s.state IS NULL OR s.state='failed') AND " +
    "NOT EXISTS (SELECT 1 FROM test_batch_items i JOIN test_batches b ON b.id=i.batch_id WHERE i.company_id=c.id AND b.event_id=c.event_id AND b.owner=? AND i.state IN ('sent','unconfirmed'))";
  return ({eventId,route,method,data,user,role}) => {
    const event=eventFor(eventId);
    const queueParams = [eventId,user.id,role === 'admin' ? 1 : 0,user.id];
    if (route==='batch-tests' && method==='GET') {
      const batch=get('SELECT * FROM test_batches WHERE event_id=? AND owner=? ORDER BY rowid DESC LIMIT 1',eventId,user.id);
      return { batch:shape(batch), eligible:get('SELECT COUNT(*) AS count' + queue,...queueParams).count };
    }
    if (route==='batch-tests' && method==='POST') {
      const limit=Number(data.count);
      const destination=emailKey(data.destination);
      must([5,10].includes(limit),400,'Choose the next 5 or next 10.');
      must(validEmail(destination),400,'Enter your test inbox address.');
      const connected=mailbox(user);
      must(config.demo || (connected && (destination===connected.email || config.pilotRecipients.has(destination))),400,
        'Connect Gmail and use your mailbox or an approved pilot inbox.');
      must(event.brief,400,'Add the event brief before creating drafts.');
      const id=randomUUID();
      const selected=tx(() => {
        const current=get("SELECT * FROM test_batches WHERE event_id=? AND owner=? AND state IN ('preparing','review','running','check')",eventId,user.id);
        must(!current,409,'Finish or discard your existing test batch first.');
        const list=all('SELECT c.id,c.name' + queue + ' ORDER BY c.rowid LIMIT ?',...queueParams,limit);
        must(list.length===limit,400,'Only '+list.length+' pending, untested companies are available for this batch.');
        run('INSERT INTO test_batches (id,event_id,owner,destination,state,created) VALUES (?,?,?,?,?,?)',id,eventId,user.id,destination,'preparing',now());
        list.forEach((company,i) => run('INSERT INTO test_batch_items (batch_id,position,company_id,company_name) VALUES (?,?,?,?)',id,i+1,company.id,company.name));
        return list;
      });
      void prepare(id,event,user,selected);
      return { batch:shape(owned(id,eventId,user)) };
    }
    const match=route.match(/^batch-tests\/([a-f0-9-]+)\/(approve|discard)$/);
    must(match && method==='POST',404,'This batch action is unavailable.');
    const [,id,action]=match;
    const batch=owned(id,eventId,user);
    if (action==='discard') {
      must(['preparing','review','failed','check'].includes(batch.state),409,'This batch cannot be dismissed right now.');
      if (batch.state==='check') must(data.checked===true,400,'Confirm that you checked the sender’s Sent folder.');
      if (batch.state==='check') {
        // Uncertain deliveries remain excluded from future test batches.
        run("UPDATE test_batch_items SET state='unconfirmed' WHERE batch_id=? AND state='check'",id);
      }
      updateBatch(id,'discarded');
      return { batch:shape(owned(id,eventId,user)) };
    }
    must(data.approved===true,400,'Approve the first five drafts and confirm the remainder may send automatically.');
    must(batch.state==='review',409,'This test batch is already running or no longer awaits approval.');
    must(!event.paused,409,'Sending is paused for this event.');
    const connection=mailbox(user);
    must(connection,403,'Connect Gmail before sending.');
    must(config.demo || batch.destination===connection.email || config.pilotRecipients.has(batch.destination),403,'This destination is outside the pilot inboxes.');
    const items=rows(id);
    must(items.length>=5 && items.every(item=>item.state==='ready' && item.subject && item.body),409,'The drafts are not ready.');
    const result=run("UPDATE test_batches SET state='running' WHERE id=? AND state='review'",id);
    must(result.changes,409,'This test batch has already been approved.');
    void sendBatch(batch,connection,user);
    return { batch:shape(owned(id,eventId,user)) };
  };
}
