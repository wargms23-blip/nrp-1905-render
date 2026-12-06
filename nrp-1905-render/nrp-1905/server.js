const express=require('express'),{Pool}=require('pg'),path=require('path'),crypto=require('crypto'),bcrypt=require('bcryptjs'),jwt=require('jsonwebtoken'),cookieParser=require('cookie-parser');
const SECRET=process.env.JWT_SECRET||crypto.randomBytes(32).toString('hex');
if(!process.env.JWT_SECRET)console.warn('JWT_SECRET not set: everyone is logged out on each restart');
// field types: s text, n number, b yes/no, l comma list, kv "name:value, ..." pairs, ref = nation id
const S={
nations:{name:'s',ruler:'s',capital:'s',government:'s',ideology:'s',color:'s',x:'n',y:'n',gdp:'n',research:'n',industry:'n',land:'n',pop:'n',power:'n',tech:'l',resources:'kv',military:'kv',allies:'kv',blurb:'s'},
companies:{name:'s',nation:'ref',industry:'s',value:'n',employees:'n',description:'s'},
organisations:{name:'s',kind:'s',nation:'ref',members:'l',description:'s'},
parties:{name:'s',nation:'ref',ideology:'s',leader:'s',seats:'n',inGovernment:'b'},
rebellions:{name:'s',nation:'ref',ideology:'s',leader:'s',strength:'n',status:'s'}};
// what a nation's own player may edit (admins may edit everything). Remove names here to lock them.
const NATION_EDIT=['gdp','research','industry','pop','power','tech','resources','military','allies','blurb','ruler','government','capital'];
const id=()=>crypto.randomBytes(4).toString('hex');
const cv=(t,v)=>{
 if(t=='n')return +v||0;
 if(t=='b')return v===true||v==='true'||v==='on';
 if(t=='l')return(Array.isArray(v)?v:String(v||'').split(',')).map(x=>String(x).trim().slice(0,100)).filter(Boolean).slice(0,50);
 if(t=='kv'){const o={};(v&&typeof v=='object'?Object.entries(v):String(v||'').split(',').map(p=>p.split(':'))).slice(0,50).forEach(([k,x])=>{k=String(k).trim().slice(0,60);x=String(x??'').trim().slice(0,100);if(k&&k!='__proto__')o[k]=x!==''&&!isNaN(+x)?+x:x});return o}
 return String(v??'').slice(0,500)};
function seed(){
 const R={Coal:8400,Iron:5200,Steel:2100,Oil:600,Grain:9800,Timber:4300,Gold:12500,Saltpetre:900,Rubber:350},M={'Line infantry divisions':42,'Field artillery batteries':120,Battleships:6,Cruisers:19,Destroyers:24,Submarines:3};
 const k=['name','ruler','capital','government','ideology','color','x','y','gdp','research','industry','land','pop','power'];
 const rows=[['Aldermere','King Aldric IV','Port Halvard','Constitutional Monarchy','Constitutional Monarchism','#7a1f1a',31,29,38,38,30,412,14.2,34],
 ['Varnholt Empire','Kaiser Wendel II','Varnburg','Federal Empire','Imperialism','#1f3a6e',36,55,52,45,45,690,31.5,60],
 ['Republic of Lysse','President Marcel Duvoir','Lysse','Republic','Liberal Republicanism','#2f6b3a',62,50,44,38,38,520,26,40],
 ['Kingdom of Moravia','King Ottokar II','Moravar','Kingdom','Agrarianism','#6b3a7a',70,76,29,35,20,300,11.4,35],
 ['Sultanate of Qasra','Sultan Idris VI','Qasrah','Sultanate','Absolute Monarchism','#b5651d',50,92,18,25,14,610,17,25],
 ['Duchy of Torvane','Duke Hendrik III','Torvane','Duchy','Nationalism','#2a7a7a',68,10,22,18,9,95,3.1,18],
 ['Cordovan Union','Chairman Elio Marsal','Cordova','Federal Union','Socialism','#444444',16,64,35,30,27,260,12.8,30],
 ['Eastern Tsardom','Tsar Mikhail IX','Novgrad','Autocracy','Absolute Monarchism','#5a4a2a',83,35,47,33,33,950,48,58]];
 const nations=rows.map(r=>({id:id(),...Object.fromEntries(k.map((x,i)=>[x,r[i]])),tech:[],resources:{...R},military:{...M},allies:{},blurb:''}));
 const un=process.env.OWNER_USER||'owner',pw=process.env.OWNER_PASS||crypto.randomBytes(6).toString('hex');
 if(!process.env.OWNER_PASS)console.log('Owner login created -> '+un+' / '+pw);
 return{users:[{id:id(),username:un,hash:bcrypt.hashSync(pw,10),role:'owner'}],nations,companies:[],organisations:[],parties:[],rebellions:[],log:[],settings:{startReal:Date.now(),startGame:Date.UTC(1905,0,1),daysPerYear:3}}}
// Neon (Postgres): the whole game state lives in one JSONB row. Saves are queued so they never overlap.
if(!process.env.DATABASE_URL){console.error('Set DATABASE_URL to your Neon connection string');process.exit(1)}
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:3});pool.on('error',e=>console.error('db',e.message));
let db,q0=Promise.resolve(),bad=false;
const save=()=>{const s=JSON.stringify(db);q0=q0.then(()=>pool.query("insert into kv(key,value) values('db',$1) on conflict(key) do update set value=excluded.value",[s])).then(()=>{bad=false},e=>{bad=true;console.error('save failed',e.message)})};
const app=express();app.set('trust proxy',1);app.use(express.json({limit:'100kb'}),cookieParser());
app.use((q,r,n)=>{if(q.method!='GET'){const j=r.json.bind(r);r.json=b=>{q0.then(()=>bad?r.status(500).type('json').send('{"error":"Database save failed, please try again"}'):j(b));return r}}n()});
app.use((q,r,n)=>{try{q.u=db.users.find(u=>u.id==jwt.verify(q.cookies.t,SECRET).id)}catch(e){}n()});
const pub=u=>({id:u.id,username:u.username,role:u.role,nation:u.nation||null}),adm=u=>u&&(u.role=='owner'||u.role=='admin');
const need=(q,r,n)=>q.u?n():r.status(401).json({error:'Login required'});
const note=(q,m)=>{db.log.push({t:Date.now(),by:q.u.username,m});db.log=db.log.slice(-500)};
const no=(r,m)=>r.status(403).json({error:m||'Not allowed'});
const tries={};
app.post('/api/login',(q,r)=>{const t=tries[q.ip]||(tries[q.ip]={n:0,t:Date.now()});if(Date.now()-t.t>9e5){t.n=0;t.t=Date.now()}
 if(t.n>=10)return r.status(429).json({error:'Too many attempts. Wait 15 minutes.'});
 const u=db.users.find(x=>x.username.toLowerCase()==String(q.body.username||'').toLowerCase());
 if(!u||!bcrypt.compareSync(String(q.body.password||''),u.hash)){t.n++;return r.status(401).json({error:'Wrong username or password'})}
 r.cookie('t',jwt.sign({id:u.id},SECRET,{expiresIn:'7d'}),{httpOnly:true,sameSite:'lax',secure:q.secure,maxAge:6048e5});r.json(pub(u))});
app.post('/api/logout',(q,r)=>{r.clearCookie('t');r.json({})});
app.get('/api/state',(q,r)=>{const o={schema:S,nationEdit:NATION_EDIT,me:q.u?pub(q.u):null,clock:{...db.settings,now:Date.now()}};for(const c in S)o[c]=db[c];
 if(adm(q.u)){o.users=db.users.map(pub);o.log=db.log.slice(-100).reverse()}r.json(o)});
const mk=(b,role,nation)=>{if(!/^[\w.-]{3,30}$/.test(b.username||'')||String(b.password||'').length<8)return'Username 3-30 chars (letters, numbers . _ -) and password 8+ chars';
 if(db.users.some(u=>u.username.toLowerCase()==b.username.toLowerCase()))return'Username taken';
 const u={id:id(),username:b.username,hash:bcrypt.hashSync(b.password,10),role};if(nation)u.nation=nation;db.users.push(u);return u};
const canUser=(q,t)=>t&&(q.u.id==t.id||q.u.role=='owner'&&t.role!='owner'||q.u.role=='admin'&&t.role=='nation');
app.post('/api/users',need,(q,r)=>{const role=q.body.role||'nation';
 if(!(q.u.role=='owner'&&role=='admin'||adm(q.u)&&role=='nation'))return no(r);
 if(role=='nation'&&!db.nations.some(n=>n.id==q.body.nation))return r.status(400).json({error:'Pick a nation'});
 const u=mk(q.body,role,role=='nation'?q.body.nation:null);if(typeof u=='string')return r.status(400).json({error:u});
 note(q,'created '+role+' account '+u.username);save();r.json(pub(u))});
app.patch('/api/users/:i',need,(q,r)=>{const t=db.users.find(u=>u.id==q.params.i);
 if(!canUser(q,t)||String(q.body.password||'').length<8)return no(r,'Not allowed, or password under 8 characters');
 t.hash=bcrypt.hashSync(q.body.password,10);note(q,'changed password of '+t.username);save();r.json({})});
app.delete('/api/users/:i',need,(q,r)=>{const t=db.users.find(u=>u.id==q.params.i);
 if(!canUser(q,t)||t.id==q.u.id||t.role=='owner')return no(r);
 db.users=db.users.filter(u=>u!=t);note(q,'deleted account '+t.username);save();r.json({})});
// In-game clock: 1 in-game year = daysPerYear real days (owner picks 2 to 5). Changing it rebases so the date never jumps.
const gd=(s,t=Date.now())=>s.startGame+(t-s.startReal)/(s.daysPerYear*864e5)*365.25*864e5;
app.patch('/api/settings',need,(q,r)=>{if(q.u.role!='owner')return no(r,'Only the owner can change the clock');
 const d=+q.body.daysPerYear,now=Date.now();
 if(!(d>=2&&d<=5))return r.status(400).json({error:'Days per year must be between 2 and 5'});
 let g=gd(db.settings,now);
 if(q.body.date){if(!/^\d{4}-\d\d-\d\d$/.test(q.body.date)||isNaN(Date.parse(q.body.date)))return r.status(400).json({error:'Bad date'});g=Date.parse(q.body.date)}
 db.settings={startReal:now,startGame:g,daysPerYear:d};note(q,'set clock: 1 year = '+d+' real days'+(q.body.date?', date '+q.body.date:''));save();r.json(db.settings)});
const col=(q,r,n)=>S[q.params.c]?n():r.status(404).json({error:'Unknown collection'});
const pick=(c,b,allowed)=>{const o={};for(const k of allowed)if(k in b)o[k]=cv(S[c][k],b[k]);return o};
const mayEdit=(q,c,rec)=>adm(q.u)?Object.keys(S[c]):c=='nations'?(rec.id==q.u.nation?NATION_EDIT:[]):(rec.nation==q.u.nation?Object.keys(S[c]).filter(k=>k!='nation'):[]);
app.post('/api/:c',need,col,(q,r)=>{const c=q.params.c,a=adm(q.u);
 if(c=='nations'&&!a)return no(r,'Only admins can add nations');
 if(!a&&q.u.role!='nation')return no(r);
 const f=pick(c,q.body,Object.keys(S[c]));for(const k in S[c])if(!(k in f))f[k]=cv(S[c][k],'');
 if(!a)f.nation=q.u.nation;
 if(!f.name)return r.status(400).json({error:'Name required'});
 if(c!='nations'&&!db.nations.some(n=>n.id==f.nation))return r.status(400).json({error:'Pick a nation'});
 const rec={id:id(),...f};
 if(c=='nations'&&q.body.username){const u=mk(q.body,'nation',rec.id);if(typeof u=='string')return r.status(400).json({error:u})}
 db[c].push(rec);note(q,'created '+c+' '+rec.name);save();r.json(rec)});
app.patch('/api/:c/:i',need,col,(q,r)=>{const c=q.params.c,rec=db[c].find(x=>x.id==q.params.i);if(!rec)return r.status(404).json({error:'Not found'});
 const al=mayEdit(q,c,rec);if(!al.length)return no(r);
 const f=pick(c,q.body,al);Object.assign(rec,f);note(q,'edited '+c+' '+rec.name+' ('+Object.keys(f).join(', ')+')');save();r.json(rec)});
app.delete('/api/:c/:i',need,col,(q,r)=>{const c=q.params.c,rec=db[c].find(x=>x.id==q.params.i);if(!rec)return r.status(404).json({error:'Not found'});
 if(!(adm(q.u)||c!='nations'&&rec.nation==q.u.nation))return no(r);
 db[c]=db[c].filter(x=>x!=rec);
 if(c=='nations'){db.users=db.users.filter(u=>u.nation!=rec.id);for(const k of['companies','organisations','parties','rebellions'])db[k]=db[k].filter(x=>x.nation!=rec.id)}
 note(q,'deleted '+c+' '+rec.name);save();r.json({})});
app.use(express.static(path.join(__dirname,'public')));
(async()=>{await pool.query('create table if not exists kv(key text primary key, value jsonb not null)');
 const x=await pool.query("select value from kv where key='db'");db=x.rows[0]?x.rows[0].value:seed();
 db.settings=db.settings||{startReal:Date.now(),startGame:Date.UTC(1905,0,1),daysPerYear:3};save();
 app.listen(process.env.PORT||3000,()=>console.log('Listening'))})().catch(e=>{console.error(e);process.exit(1)});
