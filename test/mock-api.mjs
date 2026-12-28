// 가짜 Anthropic API. 마지막 사용자 글에 따라 느린 답변(SLOW)이나 도구 호출(TOOL)을 돌려준다.
import http from 'node:http';let n=0;const sleep=ms=>new Promise(r=>setTimeout(r,ms));
http.createServer((q,r)=>{let b='';q.on('data',d=>b+=d);q.on('end',async()=>{
 if(!q.url.includes('/v1/messages')||q.url.includes('count_tokens')){r.writeHead(200,{'content-type':'application/json'});return r.end('{"input_tokens":5}')}
 let j={};try{j=JSON.parse(b)}catch{}
 const ms=j.messages||[];const from=ms.findLastIndex(m=>m.role==='assistant')+1;const c=ms.slice(from).flatMap(m=>Array.isArray(m.content)?m.content:[{type:'text',text:String(m.content||'')}]);
 const isResult=c.some(x=>x.type==='tool_result');const texts=c.filter(x=>x.type==='text').map(x=>x.text).join(' ');
 const hasTools=(j.tools||[]).some(t=>t.name==='Bash');
 const slow=hasTools&&/SLOW/.test(texts)&&!isResult, ask=hasTools&&/ASK/.test(texts)&&!isResult, tool=(ask||hasTools&&/TOOL/.test(texts))&&!isResult;
 const id=++n;const m={id:'msg_'+Date.now()+'_'+id,type:'message',role:'assistant',model:j.model||'x',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:5,output_tokens:1}};
 const word=isResult?'TOOL-DONE':slow?'SLOW':'REPLY';const parts=slow?Array.from({length:/LONG/.test(texts)?45:12},(_,i)=>`part${i+1} `).concat('SLOW-END'):[`${word}-${id}`];
 if(!j.stream){r.writeHead(200,{'content-type':'application/json'});return r.end(JSON.stringify({...m,content:[{type:'text',text:parts.join('')}],stop_reason:'end_turn'}))}
 r.writeHead(200,{'content-type':'text/event-stream'});const s=(t,o)=>r.write(`event: ${t}\ndata: ${JSON.stringify({type:t,...o})}\n\n`);
 s('message_start',{message:m});
 if(tool){s('content_block_start',{index:0,content_block:{type:'tool_use',id:'toolu_'+Date.now(),name:ask?'AskUserQuestion':'Bash',input:{}}});s('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(ask?{questions:[{question:'어떤 색으로 할까요?',header:'색',multiSelect:false,options:[{label:'빨강',description:'따뜻한 색'},{label:'파랑',description:'차가운 색'}]},{question:'어디에 쓸까요?',header:'위치',multiSelect:true,options:[{label:'제목',description:'맨 위'},{label:'본문',description:'가운데'},{label:'바닥',description:'맨 아래'}]}]}:(/TOOLBG/.test(texts)?{command:'sleep 9; echo done',description:'wait',run_in_background:true}:/TOOLB/.test(texts)?{command:'node -p 40+2',description:'calc'}:{command:'touch relay-proof.txt && echo made',description:'make a file'}))}});s('content_block_stop',{index:0});s('message_delta',{delta:{stop_reason:'tool_use',stop_sequence:null},usage:{output_tokens:9}})}
 else{s('content_block_start',{index:0,content_block:{type:'text',text:''}});for(const t of parts){s('content_block_delta',{index:0,delta:{type:'text_delta',text:t}});if(slow)await sleep(700)}s('content_block_stop',{index:0});s('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:9}})}
 s('message_stop',{});r.end()})}).listen(Number(process.env.MOCK_PORT),'127.0.0.1');
