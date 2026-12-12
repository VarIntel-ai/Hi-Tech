const componentSVG = `<svg viewBox="0 0 640 460" role="img" aria-label="Illustrative metal washer with a selectable surface finish"><defs><linearGradient id="SIDE" x1="0" y1="0" x2="1" y2="0"><stop stop-color="var(--metal-dark)"/><stop offset=".18" stop-color="var(--metal-mid)"/><stop offset=".35" stop-color="var(--metal-light)"/><stop offset=".52" stop-color="var(--metal-mid)"/><stop offset=".8" stop-color="var(--metal-dark)"/><stop offset="1" stop-color="var(--metal-mid)"/></linearGradient><linearGradient id="TOP" x1="0" y1="0" x2=".8" y2="1"><stop stop-color="var(--metal-dark)"/><stop offset=".2" stop-color="var(--metal-mid)"/><stop offset=".4" stop-color="var(--metal-light)"/><stop offset=".63" stop-color="var(--metal-edge)"/><stop offset=".84" stop-color="var(--metal-mid)"/><stop offset="1" stop-color="var(--metal-dark)"/></linearGradient><linearGradient id="HOLE" x1="0" y1="0" x2="1" y2=".7"><stop stop-color="var(--metal-dark)"/><stop offset=".55" stop-color="var(--metal-mid)"/><stop offset="1" stop-color="var(--metal-light)"/></linearGradient></defs><path d="M65 205 A255 153 0 0 1 575 205 L575 268 A255 153 0 0 1 65 268Z" fill="url(#SIDE)"/><ellipse cx="320" cy="205" rx="255" ry="153" fill="url(#TOP)"/><ellipse cx="320" cy="205" rx="112" ry="67" fill="url(#HOLE)"/><path d="M208 207 A112 67 0 0 1 432 207 L432 253 A112 67 0 0 0 208 253Z" fill="url(#HOLE)"/><ellipse cx="320" cy="253" rx="109" ry="62" fill="#e6ece0"/><path d="M65 205 A255 153 0 0 0 575 205 L575 268 A255 153 0 0 1 65 268Z" fill="url(#SIDE)"/><path d="M65 205 A255 153 0 0 1 575 205 A255 153 0 0 1 65 205 M208 205 A112 67 0 0 0 432 205 A112 67 0 0 0 208 205" fill="url(#TOP)" fill-rule="evenodd"/><ellipse cx="320" cy="205" rx="252" ry="151" fill="none" stroke="var(--metal-light)" stroke-opacity=".7" stroke-width="1.5"/><ellipse cx="320" cy="205" rx="114" ry="69" fill="none" stroke="var(--metal-light)" stroke-width="2"/><path d="M70 275 A250 148 0 0 0 570 275" fill="none" stroke="var(--metal-light)" stroke-opacity=".4"/><path d="M70 262 A250 148 0 0 0 570 262" fill="none" stroke="var(--metal-dark)" stroke-opacity=".15"/></svg>`;
document.querySelectorAll('.component').forEach((el, i) => el.innerHTML = componentSVG.replaceAll('SIDE', `side-${i}`).replaceAll('TOP', `top-${i}`).replaceAll('HOLE', `hole-${i}`));
const $=s=>document.querySelector(s);
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
const clamp=value=>Math.min(1,Math.max(0,value));
const logoNames=['Tata','Bajaj','Mahindra','Land Rover','Nissan','Suzuki','Maruti Suzuki','Jaguar','Honda','Ford','Knorr-Bremse','Toyota','Yamaha','Ola','Hero','Bosch','Cummins','Wabco'];
const badge = (name, i, duplicate = false) => `<div class="logo-badge"${duplicate ? ' aria-hidden="true"' : ''}><img src="assets/2025-02-client-${String(i+1).padStart(2,'0')}.jpg" alt="${duplicate ? '' : name}" width="110" height="110" loading="lazy"></div>`;
if($('#customer-logos')){
 $('#customer-logos').innerHTML=[0,9].map(start=>`<div class="logo-row"><div class="logo-track"><div class="logo-set">${logoNames.slice(start,start+9).map((n,i)=>badge(n,start+i)).join('')}</div><div class="logo-set duplicate" aria-hidden="true">${logoNames.slice(start,start+9).map((n,i)=>badge(n,start+i,true)).join('')}</div></div></div>`).join('');
 $('#marquee-toggle')?.addEventListener('click',e=>{const button=e.currentTarget;const paused=$('#customer-logos').classList.toggle('paused');button.setAttribute('aria-pressed',paused);button.textContent=paused?'Play badges ▷':'Pause badges Ⅱ';});
}
const instruments=[['Roughness-tester-01','Roughness tester'],['gloss-meter-02','Gloss meter'],['PH-meter','pH meter'],['conductivity-meter01','Conductivity meter'],['Oven01','Oven'],['Weighing-Balance01','Weighing balance'],['Bend-tester01','Bend tester'],['Pencil-Hardness-tester01','Pencil hardness tester'],['Impect-Tester01','Impact tester'],['Spectro-Photometer-01','Spectrophotometer']];
if($('#more-instruments'))$('#more-instruments').innerHTML=instruments.map(([file,name])=>`<article><img src="assets/2025-06-${file}.jpg" alt="${name}" width="180" height="130" loading="lazy"><p>${name}</p></article>`).join('');

// Finish colour: shared by the hero swatches, the hero washer and the configurator preview.
const names={silver:'Silver / blue',yellow:'Yellow',black:'Black'};
const finishTargets=[...document.querySelectorAll('#hero-finish-layer, #config-component')];
function setFinish(color){
 finishTargets.forEach(el=>{el.classList.remove('silver','yellow','black');el.classList.add(color);});
 document.querySelectorAll('.finish-dot').forEach(btn=>{const active=btn.dataset.finish===color;btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',active)});
 if($('#hero-finish-label'))$('#hero-finish-label').textContent=`${names[color]} passivation`;
 heroFinishChanged?.();
}
let heroFinishChanged=null;
let storedFinish=null;try{storedFinish=sessionStorage.getItem('ht-finish');}catch{}
document.querySelectorAll('.finish-dot').forEach(btn=>btn.addEventListener('click',()=>{
 setFinish(btn.dataset.finish);
 try{sessionStorage.setItem('ht-finish',btn.dataset.finish);}catch{}
 const radio=document.querySelector(`input[data-color="${btn.dataset.finish}"]`);
 if(radio){radio.checked=true;updatePreview();$('#enquiry-summary').hidden=true;}
}));

const form=$('#enquiry-form');
let updatePreview=()=>{};
if(form){
updatePreview=function(){const selected=form.querySelector('input[name="Finish look"]:checked');setFinish(selected.dataset.color);document.querySelector('#preview-title').textContent=selected.value;const process=document.querySelector('#process').value;const rack=document.querySelector('#part').selectedIndex===1;document.querySelector('#preview-process').textContent=`${process} · ${rack?'Rack':'Barrel'}`;let guidance=`Suggested handling: ${rack?'rack for brackets and larger parts':'barrel for fasteners and small parts'}.`;
if(process.startsWith('Anodising'))guidance+=' Anodising requires aluminium; please select the appropriate base metal.';
if(process==='Zinc alkaline (rack)'&&!rack)guidance+=' This process is listed for rack handling; our team will review your part.';
if(process==='Zinc barrel'&&rack)guidance+=' This process uses barrel handling; our team will review suitability.';
document.querySelector('#compatibility').textContent=guidance;
const preview=document.querySelector('.preview');
preview.classList.toggle('rack-preview',rack);
document.querySelector('#preview-spec').textContent=`${document.querySelector('#metal').value} · ${rack?'Brackets / large parts':'Fasteners / small parts'}`;
if(!matchMedia('(prefers-reduced-motion: reduce)').matches){document.querySelector('#config-component').getAnimations().forEach(a=>a.cancel());document.querySelector('#config-component').animate([{filter:'brightness(1.3)',translate:'0 -6px'},{filter:'brightness(1)',translate:'0 0'}],{duration:650,easing:'cubic-bezier(.2,.8,.2,1)'});}
}
form.addEventListener('change',()=>{updatePreview();document.querySelector('#enquiry-summary').hidden=true});form.addEventListener('input',()=>document.querySelector('#enquiry-summary').hidden=true);
let enquiryText='';form.addEventListener('submit',event=>{event.preventDefault();const entries=[...new FormData(form).entries()].map(([key,value])=>[key,value.trim()||'To be discussed']);const list=document.querySelector('#summary-details');list.replaceChildren();entries.forEach(([key,value])=>{const dt=document.createElement('dt');dt.textContent=key;const dd=document.createElement('dd');dd.textContent=value;list.append(dt,dd)});enquiryText='Hello Hi-Tech Enterprises,\n\nPlease review the following surface-finishing enquiry:\n\n'+entries.map(([key,value])=>`${key}: ${value}`).join('\n')+'\n\nPlease confirm process suitability, available finish, testing requirements and quotation.\nI will attach the drawing if applicable.\n\nThank you.';document.querySelector('#send-email').href=`mailto:hitechbawal@yahoo.co.in?subject=${encodeURIComponent('Surface finishing enquiry — '+form.elements.Company.value)}&body=${encodeURIComponent(enquiryText)}`;document.querySelector('#enquiry-summary').hidden=false;document.querySelector('#copy-status').textContent='';document.querySelector('#summary-title').focus();document.querySelector('#enquiry-summary').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'center'})});
document.querySelector('#copy-enquiry').addEventListener('click',async()=>{const status=document.querySelector('#copy-status');try{await navigator.clipboard.writeText(enquiryText);status.textContent='Enquiry copied. Paste it into an email to hitechbawal@yahoo.co.in.'}catch{const area=document.createElement('textarea');area.value=enquiryText;area.style.position='fixed';area.style.opacity='0';document.body.append(area);area.select();const copied=document.execCommand('copy');area.remove();status.textContent=copied?'Enquiry copied.':'Copy is unavailable in this browser. Use “Send enquiry by email” or select the summary above.'}});

 // Deep links: ?process=Zinc%20nickel from the expertise page, finish colour from the hero swatches.
 const wanted=new URLSearchParams(location.search).get('process');
 const processSelect=$('#process');
 if(wanted&&[...processSelect.options].some(o=>o.value===wanted))processSelect.value=wanted;
 const radio=storedFinish&&form.querySelector(`input[data-color="${storedFinish}"]`);
 if(radio&&radio.value!=='Custom / to specification')radio.checked=true;
 updatePreview();
}
// Header menu (mobile) and footer year.
const toggle=$('.menu-toggle');const nav=$('.header nav');
if(toggle&&nav){
 const closeNav=()=>{nav.classList.remove('open');toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-label','Open navigation');toggle.textContent='☰'};
 toggle.addEventListener('click',()=>{const open=nav.classList.toggle('open');toggle.setAttribute('aria-expanded',open);toggle.setAttribute('aria-label',open?'Close navigation':'Open navigation');toggle.textContent=open?'×':'☰'});
 nav.querySelectorAll('a').forEach(a=>a.addEventListener('click',closeNav));
 document.addEventListener('keydown',e=>{if(e.key==='Escape')closeNav()});
}
if($('#year'))$('#year').textContent=new Date().getFullYear();

// Hero: the washer plays the seven finishing steps by itself.
const heroArt=$('#hero-art');
if(heroArt){
 const STEP_MS=1250;
 const steps=[
  ['Degrease','Oil and dirt are washed off the raw steel.','Cleaning'],
  ['Pickle','An acid bath removes rust and scale.','Rust removal'],
  ['Plate','A layer of zinc is plated over the steel.','Zinc plating'],
  ['Passivate','A passivation coat gives the colour and extra protection.','Colour coat'],
  ['Seal','A sealer locks in the finish.','Sealing'],
  ['Dry','Parts are dried before handling.','Drying'],
  ['Test','Checked against your specification.','Testing']
 ];
 const rail=$('#hero-rail');
 const buttons=[...rail.querySelectorAll('button')];
 const status=$('#hero-status');
 const replay=$('#hero-replay');
 const stepName=$('#hero-stepname');
 let step=0,done=false,started=false,onScreen=false,timer=null,remaining=STEP_MS+300,t0=0;
 const finishName=()=>$('#hero-finish-label')?.textContent||'Finished';
 function render(){
  heroArt.dataset.step=step;
  heroArt.classList.toggle('running',started&&!motionPreference.matches);
  const label=done?'✓ Finished':`Step ${step+1} of 7 · ${steps[step][2]}`;
  if(stepName&&stepName.textContent!==label){stepName.textContent=label;stepName.classList.remove('swap');void stepName.offsetWidth;stepName.classList.add('swap');}
  buttons.forEach((b,i)=>{
   const li=b.parentElement;
   li.classList.toggle('done',done||i<step);
   li.classList.toggle('active',!done&&i===step);
   if(i===step)b.setAttribute('aria-current','step');else b.removeAttribute('aria-current');
  });
  rail.style.setProperty('--hero-progress',done?1:(step+.5)/7);
  status.innerHTML=done
   ?`<b>Finished</b>${finishName()}. Illustrative route; yours depends on your specification.`
   :`<b>${steps[step][2]}</b>${steps[step][1]}`;
  replay.hidden=!done||motionPreference.matches;
 }
 heroFinishChanged=()=>{if(done)render();};
 function clearTimer(){clearTimeout(timer);timer=null;}
 function schedule(ms){clearTimer();remaining=ms;t0=performance.now();timer=setTimeout(advance,ms);}
 function advance(){
  if(step<steps.length-1){step++;render();schedule(STEP_MS);}
  else{done=true;timer=null;render();}
 }
 const running=()=>started&&!done&&onScreen&&!document.hidden&&!motionPreference.matches;
 function sync(){
  if(running()){if(!timer)schedule(Math.max(200,remaining));}
  else if(timer){remaining-=performance.now()-t0;clearTimer();}
 }
 function showFinished(){clearTimer();step=steps.length-1;done=true;heroArt.classList.add('is-static');render();}
 buttons.forEach((b,i)=>b.addEventListener('click',()=>{
  if(motionPreference.matches)return;
  started=true;done=false;step=i;render();
  clearTimer();remaining=STEP_MS;sync();
 }));
 replay.addEventListener('click',()=>{done=false;step=0;heroArt.classList.remove('running');void heroArt.offsetWidth;started=true;render();clearTimer();remaining=STEP_MS;sync();});
 if(motionPreference.matches){showFinished();}
 else{
  render();
  if('IntersectionObserver' in window){
   new IntersectionObserver(entries=>entries.forEach(e=>{onScreen=e.isIntersecting;if(onScreen&&!started){started=true;render();}sync();}),{threshold:.3}).observe(heroArt);
  }else{onScreen=true;started=true;sync();}
  document.addEventListener('visibilitychange',sync);
 }
 motionPreference.addEventListener('change',()=>{if(motionPreference.matches)showFinished();else{heroArt.classList.remove('is-static');render();}});
}

// One scroll scheduler: header state and photo parallax only. Nothing pins or hijacks scrolling.
const parallaxPhotos=[...document.querySelectorAll('.feature-photo,.company-photo')];
const header=$('.header');
let scrollPending=false;
function renderScroll(){
 scrollPending=false;
 const top=window.scrollY;
 if(header){
  header.classList.toggle('scrolled',top>35);
  header.style.setProperty('--page-progress',top/Math.max(1,document.documentElement.scrollHeight-innerHeight));
 }
 if(motionPreference.matches)return;
 parallaxPhotos.forEach(photo=>{const r=photo.getBoundingClientRect();if(r.bottom>0&&r.top<innerHeight)photo.style.setProperty('--photo-shift',`${((innerHeight/2-r.top-r.height/2)/innerHeight)*26}px`);});
}
function scheduleScroll(){if(!scrollPending){scrollPending=true;requestAnimationFrame(renderScroll);}}
window.addEventListener('scroll',scheduleScroll,{passive:true});
window.addEventListener('resize',scheduleScroll,{passive:true});

// Reveals.
const revealElements=[...document.querySelectorAll('main h2,.cf-card,.services-grid a,.work-grid figure,.plants-grid figure,.facility-grid figure,.feature-photo,.company-photo,.automation figure,.lab-grid article,.timeline>div,.locations-grid article,.process-list details,.automation-types details,.contact,.explore-grid a,.contact-cards article')];
revealElements.forEach(el=>{el.dataset.reveal='';if(el.matches('article,a,.timeline>div,details,figure'))el.style.setProperty('--delay',`${Math.min([...el.parentNode.children].indexOf(el),3)*.1}s`);});
if('IntersectionObserver' in window&&revealElements.length){
 document.documentElement.classList.add('motion-ready');
 // A fully clipped element never counts as intersecting, so watch each one's parent and reveal its children from there.
 const byParent=new Map();
 revealElements.forEach(el=>{const p=el.parentElement;if(!byParent.has(p))byParent.set(p,[]);byParent.get(p).push(el);});
 const revealObserver=new IntersectionObserver(entries=>entries.forEach(entry=>{if(entry.isIntersecting){(byParent.get(entry.target)||[]).forEach(el=>el.classList.add('is-visible'));revealObserver.unobserve(entry.target);}}),{threshold:0,rootMargin:'0px 0px -12% 0px'});
 byParent.forEach((_,p)=>revealObserver.observe(p));
}

// Counters.
const counterFrames=new Map();
function countUp(el){
 if(el.dataset.counted)return;
 el.dataset.counted='true';
 const end=Number(el.dataset.count),start=end===1996?1900:0;
 const started=performance.now();
 function frame(now){const p=clamp((now-started)/1500);el.textContent=Math.round(start+(end-start)*(1-Math.pow(1-p,3)));if(p<1&&!motionPreference.matches)counterFrames.set(el,requestAnimationFrame(frame));else{el.textContent=end;counterFrames.delete(el);}}
 if(!motionPreference.matches)counterFrames.set(el,requestAnimationFrame(frame));
}
if('IntersectionObserver' in window){const counters=new IntersectionObserver(entries=>entries.forEach(entry=>{if(entry.isIntersecting){countUp(entry.target);counters.unobserve(entry.target);}}),{threshold:.7});document.querySelectorAll('[data-count]').forEach(el=>counters.observe(el));}
motionPreference.addEventListener('change',()=>{counterFrames.forEach((id,el)=>{cancelAnimationFrame(id);el.textContent=el.dataset.count;});counterFrames.clear();scheduleScroll();});
renderScroll();

// Contact form: checks fields as you go, posts to /api/contact (sent with sendmail on the server).
const contactForm=$('#contact-form');
if(contactForm){
 const card=contactForm.closest('.cf-card');
 const submit=contactForm.querySelector('.cf-submit');
 const status=$('#cf-status');
 const done=$('#cf-done');
 const fallback='Please call <a href="tel:+919215692709">+91 92156 92709</a> or email <a href="mailto:hitechbawal@yahoo.co.in">hitechbawal@yahoo.co.in</a>.';
 const rules={
  name:v=>v.trim()?'':'Please enter your name.',
  contact:v=>{const t=v.trim();if(!t)return 'Please give a phone number or email so we can reply.';
   if(t.includes('@'))return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t)?'':'This email address looks incomplete.';
   return /^[0-9+()\-\s]{7,20}$/.test(t)&&t.replace(/\D/g,'').length>=7?'':'Please enter a phone number or an email address.';},
  message:v=>v.trim().length>=5?'':'Please tell us a little about what you need.'
 };
 function showError(name,msg,shake){
  const input=contactForm.elements[name];const field=input.closest('.cf-field');
  field.classList.toggle('invalid',!!msg);input.setAttribute('aria-invalid',msg?'true':'false');
  field.querySelector('.cf-err').textContent=msg||'';
  if(msg&&shake&&!motionPreference.matches){field.classList.remove('shake');void field.offsetWidth;field.classList.add('shake');}
 }
 Object.keys(rules).forEach(name=>{
  const input=contactForm.elements[name];
  input.addEventListener('blur',()=>{if(input.value)showError(name,rules[name](input.value));});
  input.addEventListener('input',()=>{if(input.closest('.cf-field').classList.contains('invalid'))showError(name,rules[name](input.value));});
 });
 // The message box grows with the text (up to a limit) and counts the characters left.
 const msg=contactForm.elements.message,count=$('#cf-count');
 const fit=()=>{msg.style.height='auto';msg.style.height=`${Math.min(msg.scrollHeight+2,520)}px`;const n=msg.value.length;count.textContent=`${n.toLocaleString('en-IN')} / 4,000`;count.classList.toggle('near',n>3600);};
 msg.addEventListener('input',fit);
 card.addEventListener('pointermove',e=>{const r=card.getBoundingClientRect();card.style.setProperty('--mx',`${e.clientX-r.left}px`);card.style.setProperty('--my',`${e.clientY-r.top}px`);});
 contactForm.addEventListener('submit',async e=>{
  e.preventDefault();status.textContent='';
  let first=null;
  Object.keys(rules).forEach(name=>{const msg=rules[name](contactForm.elements[name].value);showError(name,msg,true);if(msg&&!first)first=contactForm.elements[name];});
  if(first){first.focus();return;}
  const data=Object.fromEntries(new FormData(contactForm));
  submit.classList.add('sending');submit.querySelector('.cf-text').textContent='Sending…';
  try{
   const res=await fetch('/api/contact',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
   const body=await res.json().catch(()=>({}));
   if(res.ok&&body.ok){
    $('#cf-ref').textContent=body.ref;
    card.classList.add('leaving');
    setTimeout(()=>{contactForm.hidden=true;card.classList.remove('leaving');done.hidden=false;done.focus();},motionPreference.matches?0:350);
    return;
   }
   if(body.errors){Object.entries(body.errors).forEach(([k,v])=>contactForm.elements[k]&&showError(k,v,true));status.textContent='Please check the highlighted fields.';}
   else status.innerHTML=`${body.error||'We could not send your message just now.'} ${fallback}`;
  }catch{status.innerHTML=`We could not reach the server. ${fallback}`;}
  submit.classList.remove('sending');submit.querySelector('.cf-text').textContent='Send message';
 });
 $('#cf-again').addEventListener('click',()=>{
  contactForm.reset();Object.keys(rules).forEach(n=>showError(n,''));fit();
  submit.classList.remove('sending');submit.querySelector('.cf-text').textContent='Send message';
  done.hidden=true;contactForm.hidden=false;contactForm.elements.name.focus();
 });
}
// Years in business, kept current from the 1996 founding.
document.querySelectorAll('[data-years]').forEach(el=>el.textContent=new Date().getFullYear()-1996);

// Components delivered, also shown in the visitor's own currency (approximate). Indian visitors see rupees only.
const fxLocal=$('#fx-local');
if(fxLocal){
 const RUPEES=91e7; // ₹91 crore
 // Fallback rates: units of each currency per rupee, approximate. Replaced by today's rate when it can be fetched.
 const FALLBACK={USD:.0112,EUR:.0096,GBP:.0084,AED:.041,SAR:.042,QAR:.041,KWD:.0034,OMR:.0043,BHD:.0042,SGD:.0145,MYR:.047,THB:.36,IDR:183,JPY:1.7,CNY:.08,KRW:15.8,AUD:.017,NZD:.019,CAD:.0155,MXN:.2,BRL:.061,ZAR:.2,NGN:16,KES:1.45,TRY:.46,RUB:.9,CHF:.0089,SEK:.105,NOK:.113,DKK:.072,PLN:.041,CZK:.24,HUF:3.9,BDT:1.37,LKR:3.3,NPR:1.6,PKR:3.1,VND:290,PHP:.65};
 const BY_REGION={US:'USD',GB:'GBP',AE:'AED',SA:'SAR',QA:'QAR',KW:'KWD',OM:'OMR',BH:'BHD',SG:'SGD',MY:'MYR',TH:'THB',ID:'IDR',JP:'JPY',CN:'CNY',KR:'KRW',AU:'AUD',NZ:'NZD',CA:'CAD',MX:'MXN',BR:'BRL',ZA:'ZAR',NG:'NGN',KE:'KES',TR:'TRY',RU:'RUB',CH:'CHF',SE:'SEK',NO:'NOK',DK:'DKK',PL:'PLN',CZ:'CZK',HU:'HUF',BD:'BDT',LK:'LKR',NP:'NPR',PK:'PKR',VN:'VND',PH:'PHP',DE:'EUR',FR:'EUR',IT:'EUR',ES:'EUR',NL:'EUR',BE:'EUR',AT:'EUR',IE:'EUR',PT:'EUR',FI:'EUR',GR:'EUR',SK:'EUR',SI:'EUR',LU:'EUR',IN:'INR'};
 const BY_ZONE={'Asia/Kolkata':'INR','Asia/Calcutta':'INR','Asia/Dubai':'AED','Asia/Riyadh':'SAR','Asia/Qatar':'QAR','Asia/Singapore':'SGD','Asia/Tokyo':'JPY','Asia/Shanghai':'CNY','Asia/Seoul':'KRW','Asia/Bangkok':'THB','Asia/Jakarta':'IDR','Asia/Kuala_Lumpur':'MYR','Asia/Dhaka':'BDT','Asia/Colombo':'LKR','Asia/Kathmandu':'NPR','Asia/Karachi':'PKR','Europe/London':'GBP','Europe/Zurich':'CHF','Europe/Istanbul':'TRY','Europe/Moscow':'RUB','Africa/Johannesburg':'ZAR','Africa/Lagos':'NGN','Africa/Nairobi':'KES','Australia/Sydney':'AUD','Australia/Melbourne':'AUD','Pacific/Auckland':'NZD','America/Sao_Paulo':'BRL','America/Mexico_City':'MXN','America/Toronto':'CAD'};
 const lang=navigator.languages?.[0]||navigator.language||'en';
 let zone='';try{zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'';}catch{}
 // Time zone first: it reflects where the visitor is, while browser language is often just en-US.
 let currency=BY_ZONE[zone];
 if(!currency&&/^Europe\//.test(zone))currency='EUR';
 if(!currency&&/^America\//.test(zone))currency='USD';
 if(!currency){const region=(lang.split('-')[1]||'').toUpperCase();currency=BY_REGION[region];}
 const show=rate=>{
  if(!rate)return;
  let text;try{text=new Intl.NumberFormat(lang,{style:'currency',currency,notation:'compact',maximumFractionDigits:RUPEES*rate>=1e10?0:1,currencyDisplay:'narrowSymbol'}).format(RUPEES*rate);}catch{return;}
  fxLocal.textContent=`≈ ${text}+${text.includes(currency)?'':' '+currency}`;
  fxLocal.title=`Approximate conversion of ₹91 crore at a recent exchange rate.`;
  fxLocal.hidden=false;
 };
 if(currency&&currency!=='INR'){
  let cached=null;try{cached=JSON.parse(sessionStorage.getItem('ht-fx')||'null');}catch{}
  if(cached&&cached.c===currency)show(cached.r);
  else{
   show(FALLBACK[currency]);
   fetch('https://open.er-api.com/v6/latest/INR').then(r=>r.json()).then(d=>{const r=d?.rates?.[currency];if(r){show(r);try{sessionStorage.setItem('ht-fx',JSON.stringify({c:currency,r}));}catch{}}}).catch(()=>{});
  }
 }
}

// Quality lab: question tabs, order flow that plays once in view, instrument filter.
const qlTabs=[...document.querySelectorAll('.ql-tabs [role="tab"]')];
if(qlTabs.length){
 const select=(tab,focus)=>{qlTabs.forEach(t=>{const on=t===tab;t.setAttribute('aria-selected',on);t.tabIndex=on?0:-1;document.getElementById(t.getAttribute('aria-controls')).hidden=!on;});if(focus)tab.focus();};
 qlTabs.forEach((t,i)=>{
  t.addEventListener('click',()=>select(t));
  t.addEventListener('keydown',e=>{const k={ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1}[e.key];if(k){e.preventDefault();select(qlTabs[(i+k+qlTabs.length)%qlTabs.length],true);}else if(e.key==='Home'){e.preventDefault();select(qlTabs[0],true);}else if(e.key==='End'){e.preventDefault();select(qlTabs.at(-1),true);}});
 });
}
const qlFlow=$('.ql-flow');
if(qlFlow){if(!('IntersectionObserver' in window)||motionPreference.matches)qlFlow.classList.add('run');else{const o=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){qlFlow.classList.add('run');o.disconnect();}}),{threshold:.45});o.observe(qlFlow);}}
const qlChips=[...document.querySelectorAll('.ql-chip')];
qlChips.forEach(chip=>chip.addEventListener('click',()=>{
 qlChips.forEach(c=>c.setAttribute('aria-pressed',c===chip));
 const f=chip.dataset.filter;let n=0;
 document.querySelectorAll('#ql-grid article').forEach(a=>{const show=f==='all'||a.dataset.area===f;a.hidden=!show;a.classList.remove('show');if(show){a.style.animationDelay=`${Math.min(n++,8)*.04}s`;void a.offsetWidth;a.classList.add('show');}});
}));
// Quality lab hero: replay the measuring sequence every few seconds while it is on screen.
const qlVisual=$('#ql-visual');
if(qlVisual&&!motionPreference.matches){
 let loop=null;const play=()=>{qlVisual.classList.remove('play');void qlVisual.offsetWidth;qlVisual.classList.add('play');};
 let seen=!('IntersectionObserver' in window);
 const start=()=>{if(!loop){play();loop=setInterval(play,9500);}};
 const stop=()=>{clearInterval(loop);loop=null;};
 const sync=()=>seen&&!document.hidden?start():stop();
 if(!seen)new IntersectionObserver(es=>es.forEach(e=>{seen=e.isIntersecting;sync();}),{threshold:.35}).observe(qlVisual);else sync();
 document.addEventListener('visibilitychange',sync);
}
const qlHours=$('#ql-hours');
if(qlHours){if(!('IntersectionObserver' in window)||motionPreference.matches)qlHours.classList.add('run');else{const o=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){qlHours.classList.add('run');o.disconnect();}}),{threshold:.6});o.observe(qlHours);}}
// Quality hero: instrument tour. Moves on every few seconds, pauses on hover, focus or when off screen.
const ib=$('#ib');
if(ib){
 const MS=4200;ib.style.setProperty('--ib-ms',MS+'ms');
 const slides=[...ib.querySelectorAll('.ib-slide')],thumbs=[...ib.querySelectorAll('.ib-thumbs button')];
 let cur=0,timer=null,hover=false,seen=false;
 const show=(i,focus)=>{
  cur=(i+slides.length)%slides.length;
  slides.forEach((s,k)=>{const on=k===cur;s.hidden=!on;s.classList.toggle('is-on',false);});
  void slides[cur].offsetWidth;slides[cur].classList.add('is-on');
  thumbs.forEach((t,k)=>{t.setAttribute('aria-selected',k===cur);t.tabIndex=k===cur?0:-1;const p=t.querySelector('.ib-prog');p.style.animation='none';void p.offsetWidth;p.style.animation='';});
  thumbs[cur].scrollIntoView({block:'nearest',inline:'nearest'});
  if(focus)thumbs[cur].focus();
  restart();
 };
 const running=()=>seen&&!hover&&!document.hidden&&!motionPreference.matches;
 function restart(){clearTimeout(timer);timer=null;ib.classList.toggle('paused',!running());if(running()){const p=thumbs[cur].querySelector('.ib-prog');p.style.animation='none';void p.offsetWidth;p.style.animation='';timer=setTimeout(()=>show(cur+1),MS);}}
 thumbs.forEach((t,k)=>{t.addEventListener('click',()=>show(k));t.addEventListener('keydown',e=>{const d={ArrowRight:1,ArrowLeft:-1}[e.key];if(d){e.preventDefault();show(cur+d,true);}});});
 ib.addEventListener('pointerenter',()=>{hover=true;restart();});ib.addEventListener('pointerleave',()=>{hover=false;restart();});
 ib.addEventListener('focusin',()=>{hover=true;restart();});ib.addEventListener('focusout',()=>{hover=false;restart();});
 document.addEventListener('visibilitychange',restart);
 if('IntersectionObserver' in window)new IntersectionObserver(es=>es.forEach(e=>{seen=e.isIntersecting;restart();}),{threshold:.3}).observe(ib);else{seen=true;restart();}
}
