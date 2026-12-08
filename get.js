const DB = {
  users: 'hired_users',
  session: 'hired_session',
  jobs: 'hired_jobs',
  applications: 'hired_applications'
};
const supabaseConfig = window.GETJOB_SUPABASE_CONFIG;
const supabaseClient = window.supabase && supabaseConfig && supabaseConfig.url && supabaseConfig.anonKey
  ? window.supabase.createClient(supabaseConfig.url, supabaseConfig.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  })
  : null;

const seedJobs = [
  { id:'job-1', ownerId:'seed', title:'Senior Product Designer', company:'Northstar', location:'New York, NY', jobType:'Full-time', salary:'$140k – $170k', description:'Northstar is looking for a Senior Product Designer to shape thoughtful experiences used by millions.\n\nYou will lead design from discovery through delivery, partner closely with product and engineering, and help evolve a distinctive design system.\n\nWhat you bring:\n• 5+ years of product design experience\n• Strong systems thinking and prototyping skills\n• Clear communication and collaborative leadership', applyMethod:'site', applyTarget:'', createdAt:Date.now()-86400000 },
  { id:'job-2', ownerId:'seed', title:'Frontend Engineer', company:'Prisma', location:'Worldwide', jobType:'Full-time', salary:'$155k – $185k', description:'Join our frontend team building fast, accessible tools for modern engineering teams.\n\nYou will own core product surfaces, improve performance, and collaborate with designers and infrastructure engineers.\n\nRequirements:\n• Deep JavaScript and TypeScript knowledge\n• Experience with React and component architecture\n• An eye for polish and product quality', applyMethod:'link', applyTarget:'https://example.com/careers/frontend', createdAt:Date.now()-172800000 },
  { id:'job-3', ownerId:'seed', title:'Growth Marketing Lead', company:'Vela', location:'Austin, TX', jobType:'Full-time', salary:'$120k – $145k', description:'Vela is hiring a Growth Marketing Lead to build the next chapter of our customer acquisition strategy.\n\nOwn experiments across content, lifecycle, partnerships, and paid channels. Turn insights into repeatable programs and a thriving community.\n\nYou bring 6+ years of growth experience, sharp analysis, and a bias toward testing.', applyMethod:'email', applyTarget:'careers@vela.example', createdAt:Date.now()-259200000 },
  { id:'job-4', ownerId:'seed', title:'Customer Success Manager', company:'Arcwell', location:'Denver, CO', jobType:'Full-time', salary:'$95k – $115k', description:'Help ambitious teams get lasting value from Arcwell.\n\nYou will guide enterprise customers through onboarding, adoption, and renewal while acting as their internal advocate.\n\nPrior customer success, account management, or consulting experience is required.', applyMethod:'site', applyTarget:'', createdAt:Date.now()-345600000 },
  { id:'job-5', ownerId:'seed', title:'Brand & Content Strategist', company:'Common Good', location:'Worldwide', jobType:'Contract', salary:'$70–$95 / hour', description:'Create category-defining stories for a new generation of responsible organizations.\n\nThis 6-month contract includes brand narrative, editorial planning, campaign concepts, and team workshops.\n\nWe are looking for 4+ years of brand or editorial strategy experience.', applyMethod:'link', applyTarget:'https://example.com/jobs/brand-strategist', createdAt:Date.now()-432000000 }
];

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function write(key, value) { localStorage.setItem(key, JSON.stringify(value)); }
function uid(prefix) { return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2,8)}`; }
function escapeHtml(value='') {
  return String(value).replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#039;' })[char]);
}
function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
function readFileAsDataUrl(file) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.addEventListener('load',()=>{
      if (typeof reader.result==='string') resolve(reader.result);
      else reject(new Error('The selected CV could not be read.'));
    });
    reader.addEventListener('error',()=>reject(reader.error || new Error('The selected CV could not be read.')));
    reader.readAsDataURL(file);
  });
}
async function removeUploadedCv(path) {
  try {
    const result=await supabaseClient.storage.from('application-cvs').remove([path]);
    if (result.error) console.error('Unable to remove CV after application submission failed:',result.error);
  } catch (error) {
    console.error('Unable to remove CV after application submission failed:',error);
  }
}
function safeExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}
function authErrorMessage(error) {
  const message = error.message || 'Unable to connect to your account.';
  const cooldown = message.match(/only request this after\s+(\d+)\s+seconds?/i);
  if (!cooldown) return message;
  return `Sign-up email is temporarily rate-limited. Wait ${cooldown[1]} seconds before trying again. If you already submitted a request, check your inbox and spam folder for a confirmation link.`;
}
function initData() {
  if (!read(DB.jobs, null)) write(DB.jobs, seedJobs);
  if (!read(DB.users, null)) write(DB.users, []);
  if (!read(DB.applications, null)) write(DB.applications, []);
}

let currentUser = supabaseClient ? null : read(DB.session, null);
let selectedJobId = null;
let localJobsOnly = false;
let savedJobIds = new Set(read('hired_saved_jobs', []));
let remoteJobs = [];
let remoteApplications = [];
let realtimeChannel = null;
const $ = selector => document.querySelector(selector);
const authGate = $('#auth-gate');
const app = $('#app');
let authMode = 'register';

function mapRemoteJob(row) {
  return {
    id: row.id, ownerId: row.owner_id, title: row.title, company: row.company,
    location: row.location, jobType: row.job_type,
    isLocalJob: row.is_local || false,
    salary: row.salary, description: row.description, applyMethod: row.apply_method,
    applyTarget: row.apply_target, createdAt: Date.parse(row.created_at)
  };
}
function mapRemoteApplication(row) {
  return {
    id: row.id, jobId: row.job_id, applicantId: row.applicant_id,
    name: row.name, email: row.email, phone: row.phone || '', resume: row.resume || '',
    experience: row.experience || '', message: row.message || '',
    status: row.status, createdAt: Date.parse(row.created_at)
  };
}
function throwOnSupabaseError(result) {
  if (result.error) throw result.error;
  return result.data;
}
async function migrateLegacyOwnedJobs(authUser) {
  const legacySession=read(DB.session,null);
  const legacyUsers=read(DB.users,[]);
  const legacyIds=new Set(legacyUsers
    .filter(user=>user.email===authUser.email)
    .map(user=>user.id));
  if (legacySession?.email===authUser.email) legacyIds.add(legacySession.id);
  if (!legacyIds.size) return;
  const legacyJobs=read(DB.jobs,seedJobs)
    .filter(job=>legacyIds.has(job.ownerId) && job.id);
  if (!legacyJobs.length) return;
  for (const job of legacyJobs) {
    const result=await supabaseClient.from('jobs').upsert({
      legacy_id:String(job.id),owner_id:authUser.id,title:job.title,company:job.company,
      location:job.location,job_type:job.jobType,salary:job.salary || '',
      description:job.description,apply_method:job.applyMethod,apply_target:job.applyTarget || '',
      is_local:job.isLocalJob || false
    },{onConflict:'legacy_id',ignoreDuplicates:true});
    if (result.error?.message?.includes('PREMIUM_REQUIRED')) {
      showToast('Upgrade to Premium to migrate additional existing job posts.');
      break;
    }
    throwOnSupabaseError(result);
  }
}
async function loadRemoteData() {
  const jobsResult=await supabaseClient.from('jobs').select('*').order('created_at',{ascending:false});
  remoteJobs = throwOnSupabaseError(jobsResult).map(mapRemoteJob);
  const ownedJobIds=remoteJobs.filter(job=>job.ownerId===currentUser.id).map(job=>job.id);
  const ownerApplicationsRequest=ownedJobIds.length
    ?supabaseClient.from('applications').select('*').in('job_id',ownedJobIds)
    :Promise.resolve({data:[],error:null});
  const [ownerApplicationsResult, applicantApplicationsResult]=await Promise.all([
    ownerApplicationsRequest,
    supabaseClient.from('applications').select('*').eq('applicant_id',currentUser.id)
  ]);
  const applicationRows=[
    ...throwOnSupabaseError(ownerApplicationsResult),
    ...throwOnSupabaseError(applicantApplicationsResult)
  ];
  remoteApplications=[...new Map(applicationRows.map(row=>[row.id,mapRemoteApplication(row)])).values()];
  try {
    const entitlementResult=await supabaseClient.from('job_posting_entitlements')
      .select('job_posts_used,premium_until').eq('user_id',currentUser.id).maybeSingle();
    const entitlement=throwOnSupabaseError(entitlementResult);
    currentUser.jobPostsUsed=Number(entitlement?.job_posts_used || 0);
    currentUser.premiumUntil=entitlement?.premium_until || '';
  } catch (error) {
    showRemoteError(error);
  }
  renderAll();
}
async function activateRemoteUser(authUser) {
  const metadata = authUser.user_metadata || {};
  currentUser = {
    id: authUser.id,
    name: metadata.full_name || authUser.email,
    email: authUser.email,
    role: metadata.role || 'seeker',
    profilePhoto: '',
    profilePhotoPath: '',
    jobPostsUsed: 0,
    premiumUntil: ''
  };
  remoteJobs=[];
  remoteApplications=[];
  try {
    const profileResult=await supabaseClient.from('profiles')
      .select('id, full_name, role, profile_photo_url, profile_photo_path')
      .eq('id',authUser.id).maybeSingle();
    const profile=throwOnSupabaseError(profileResult);
    currentUser.name=profile?.full_name || currentUser.name;
    currentUser.role=profile?.role || currentUser.role;
    currentUser.profilePhoto=profile?.profile_photo_url || '';
    currentUser.profilePhotoPath=profile?.profile_photo_path || '';
  } catch (error) {
    showRemoteError(error);
  }
  try { await migrateLegacyOwnedJobs(authUser); }
  catch (error) { showRemoteError(error); }
  try { await loadRemoteData(); }
  catch (error) { showRemoteError(error); }
  if (realtimeChannel) await supabaseClient.removeChannel(realtimeChannel);
  realtimeChannel = supabaseClient.channel(`getjob-${currentUser.id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, () => loadRemoteData().catch(showRemoteError))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'applications' }, () => loadRemoteData().catch(showRemoteError))
    .subscribe();
  if (await verifyPremiumCheckoutReturn()) await loadRemoteData();
  showApp();
}
function showRemoteError(error) {
  console.error('GETJOB cloud sync failed:', error);
  showToast(`Cloud sync error: ${error.message || 'Please try again.'}`);
}
async function updateGoogleProviderAvailability() {
  const options=$('#google-auth-options');
  const note=$('#google-auth-note');
  if (!supabaseClient) {
    options.hidden=true;
    note.textContent='Google sign-in is unavailable in local mode. Use email and password.';
    note.hidden=false;
    return;
  }
  try {
    const response=await fetch(`${supabaseConfig.url.replace(/\/+$/,'')}/auth/v1/settings`,{
      headers:{apikey:supabaseConfig.anonKey}
    });
    if (!response.ok) throw new Error(`Provider check failed (${response.status})`);
    const settings=await response.json();
    const enabled=settings.external?.google===true;
    options.hidden=!enabled;
    note.hidden=enabled;
    note.textContent=enabled?'':'Google sign-in is not enabled yet. Use email and password.';
  } catch (error) {
    console.error('Unable to check Google sign-in availability:',error);
    options.hidden=true;
    note.textContent='Google sign-in could not be verified. Use email and password.';
    note.hidden=false;
  }
}

function showAuth() {
  $('#session-loading').hidden=true;
  authGate.hidden=false;
  app.hidden=true;
  $('#auth-password').value='';
  $('#auth-error').textContent='';
}
function showApp() {
  $('#session-loading').hidden=true;
  authGate.hidden=true; app.hidden=false;
  $('#cloud-warning-app').hidden=Boolean(supabaseClient);
  renderProfileAvatar();
  $('#profile-name').textContent=currentUser.name;
  $('#profile-email').textContent=currentUser.email;
  setRoute(location.hash || '#jobs');
  renderAll();
}
function setAuthMode(mode) {
  authMode=mode;
  $('#register-fields').hidden=mode==='login';
  $('#auth-eyebrow').textContent=mode==='login'?'GOOD TO SEE YOU':'WELCOME';
  $('#auth-title').textContent=mode==='login'?'Welcome back':'Create your account';
  $('#auth-subtitle').textContent=mode==='login'?'Log in to continue finding great work.':'Join a community built around great work.';
  $('#auth-submit').innerHTML=mode==='login'?'Log in <span>→</span>':'Create account <span>→</span>';
  $('#auth-switch').textContent=mode==='login'?'Create account':'Log in';
  $('#auth-error').textContent='';
}

$('#auth-switch').addEventListener('click', () => setAuthMode(authMode==='login'?'register':'login'));
$('#auth-form').addEventListener('submit', async event => {
  event.preventDefault();
  const email=$('#auth-email').value.trim().toLowerCase();
  const password=$('#auth-password').value;
  const error=$('#auth-error');
  if (supabaseClient) {
    if (!email || !password) { error.textContent='Enter your email and password.'; return; }
    if (authMode==='register' && !$('#auth-name').value.trim()) { error.textContent='Enter your full name.'; return; }
    const submitButton=$('#auth-submit');
    submitButton.disabled=true;
    submitButton.setAttribute('aria-busy','true');
    try {
      if (authMode==='register') {
        const name=$('#auth-name').value.trim();
        const result=await supabaseClient.auth.signUp({
          email, password,
          options:{data:{full_name:name,role:$('#auth-role').value}}
        });
        if (result.error) throw result.error;
        if (!result.data.session) {
          error.textContent='Email confirmation is enabled in Supabase. Disable Confirm email under Authentication → Providers → Email to allow immediate sign-in.';
          return;
        }
        await activateRemoteUser(result.data.user);
      } else {
        const result=await supabaseClient.auth.signInWithPassword({email,password});
        if (result.error) throw result.error;
        await activateRemoteUser(result.data.user);
      }
    } catch (cloudError) {
      error.textContent=authErrorMessage(cloudError);
    } finally {
      submitButton.disabled=false;
      submitButton.removeAttribute('aria-busy');
    }
    return;
  }
  const users=read(DB.users, []);
  if (!email || !password) { error.textContent='Enter your email and password.'; return; }
  if (password.length<6) { error.textContent='Password must be at least 6 characters.'; return; }
  if (authMode==='register') {
    const name=$('#auth-name').value.trim();
    if (!name) { error.textContent='Enter your full name.'; return; }
    if (users.some(user=>user.email===email)) { error.textContent='An account with this email already exists.'; return; }
    currentUser={id:uid('user'),name,email,password,role:$('#auth-role').value};
    users.push(currentUser); write(DB.users,users);
  } else {
    const found=users.find(user=>user.email===email && user.password===password);
    if (!found) { error.textContent='Email or password is incorrect.'; return; }
    currentUser=found;
  }
  write(DB.session,currentUser);
  showApp();
});
$('#google-login').addEventListener('click', async () => {
  if (supabaseClient) {
    try {
      const { error }=await supabaseClient.auth.signInWithOAuth({
        provider:'google',
        options:{redirectTo:window.location.href.split('#')[0]}
      });
      if (error) $('#auth-error').textContent=error.message;
    } catch (error) { $('#auth-error').textContent=error.message || 'Google sign-in failed.'; }
    return;
  }
  $('#auth-error').textContent='Google sign-in is unavailable in local mode. Use email and password.';
});
$('#logout-button').addEventListener('click', async () => {
  if (supabaseClient) {
    try {
      const { error }=await supabaseClient.auth.signOut();
      if (error) throw error;
      if (realtimeChannel) await supabaseClient.removeChannel(realtimeChannel);
      realtimeChannel=null;
    } catch (error) { showRemoteError(error); return; }
  }
  localStorage.removeItem(DB.session); currentUser=null; $('#profile-dropdown').hidden=true; showAuth();
});
$('#profile-button').addEventListener('click', () => { $('#profile-dropdown').hidden=!$('#profile-dropdown').hidden; });
document.addEventListener('click', event => { if (!event.target.closest('.profile-menu')) $('#profile-dropdown').hidden=true; });

function renderProfileAvatar(){
  const avatar=$('#header-avatar');
  if (currentUser.profilePhoto) {
    avatar.innerHTML=`<img src="${escapeHtml(currentUser.profilePhoto)}" alt="Profile photo">`;
  } else {
    avatar.textContent=(currentUser.name || currentUser.email).charAt(0).toUpperCase();
  }
  $('#remove-profile-photo').hidden=!currentUser.profilePhoto;
}

async function saveCurrentUser(){
  if (supabaseClient) {
    const result=await supabaseClient.from('profiles').update({
      full_name:currentUser.name, role:currentUser.role,
      profile_photo_url:currentUser.profilePhoto || null,
      profile_photo_path:currentUser.profilePhotoPath || null
    }).eq('id',currentUser.id);
    throwOnSupabaseError(result);
    renderProfileAvatar();
    return;
  }
  write(DB.session,currentUser);
  const users=read(DB.users,[]);
  const index=users.findIndex(user=>user.id===currentUser.id);
  if (index>=0){ users[index]=currentUser; write(DB.users,users); }
  renderProfileAvatar();
}

$('#profile-photo-input').addEventListener('change',async event=>{
  const file=event.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { showToast('Please choose an image file'); return; }
  if (file.size>2*1024*1024) { showToast('Profile photo must be smaller than 2 MB'); event.target.value=''; return; }
  if (supabaseClient) {
    try {
      const extension=file.name.split('.').pop().replace(/[^a-zA-Z0-9]/g,'') || 'img';
      const path=`${currentUser.id}/${uid('profile')}.${extension}`;
      const upload=await supabaseClient.storage.from('profile-photos').upload(path,file,{contentType:file.type});
      if (upload.error) throw upload.error;
      const previousPath=currentUser.profilePhotoPath;
      currentUser.profilePhotoPath=path;
      currentUser.profilePhoto=supabaseClient.storage.from('profile-photos').getPublicUrl(path).data.publicUrl;
      await saveCurrentUser();
      if (previousPath) {
        const removed=await supabaseClient.storage.from('profile-photos').remove([previousPath]);
        if (removed.error) showRemoteError(removed.error);
      }
      showToast('Profile photo updated');
    } catch (error) { showRemoteError(error); }
    event.target.value='';
    return;
  }
  const reader=new FileReader();
  reader.onload=()=>{
    currentUser.profilePhoto=reader.result;
    saveCurrentUser();
    showToast('Profile photo updated');
  };
  reader.readAsDataURL(file);
  event.target.value='';
});

$('#remove-profile-photo').addEventListener('click',async ()=>{
  try {
    if (supabaseClient && currentUser.profilePhotoPath) {
      const removed=await supabaseClient.storage.from('profile-photos').remove([currentUser.profilePhotoPath]);
      if (removed.error) throw removed.error;
    }
    delete currentUser.profilePhoto;
    delete currentUser.profilePhotoPath;
    await saveCurrentUser();
    showToast('Profile photo removed');
  } catch (error) { showRemoteError(error); }
});

function setRoute(hash) {
  const route=hash.replace('#','') || 'jobs';
  localJobsOnly=route==='localjobs';
  $('#jobs-eyebrow').textContent=localJobsOnly?'FIND WORK IN YOUR COMMUNITY':'DISCOVER YOUR NEXT ROLE';
  $('#jobs-title').innerHTML=localJobsOnly?'Find local work <em>near you.</em>':'Find work that <em>matters.</em>';
  document.querySelectorAll('.view').forEach(view=>view.hidden=true);
  document.querySelectorAll('.nav-link').forEach(link=>link.classList.toggle('active',link.dataset.route===route));
  if (route==='about') $('#about-view').hidden=false;
  else if (route==='applied') $('#applied-view').hidden=false;
  else if (route==='myjobs') $('#myjobs-view').hidden=false;
  else $('#jobs-view').hidden=false;
  if (route==='jobs' || localJobsOnly) renderJobs();
  if (route==='applied') renderApplied();
  if (route==='myjobs') {
    if (supabaseClient) loadRemoteData().catch(showRemoteError);
    else renderOwnerJobs();
  }
}
window.addEventListener('hashchange',()=>setRoute(location.hash));

function getJobs(){ return supabaseClient?remoteJobs:read(DB.jobs,seedJobs); }
function getApplications(){ return supabaseClient?remoteApplications:read(DB.applications,[]); }
function companyColor(company){
  const colors=['#db7460','#65809b','#73985a','#806b9c','#b08a54','#537b78'];
  let sum=[...company].reduce((acc,char)=>acc+char.charCodeAt(0),0);
  return colors[sum%colors.length];
}
function relativeTime(timestamp){
  const days=Math.max(0,Math.floor((Date.now()-timestamp)/86400000));
  if (days===0) return 'Today';
  if (days===1) return '1d ago';
  return `${days}d ago`;
}
function getJobPostsUsed(){
  if (supabaseClient) return Number(currentUser?.jobPostsUsed) || 0;
  const key=`hired_job_posts_used_${currentUser.id}`;
  const stored=read(key,null);
  if (Number.isFinite(stored)) return Math.max(0,stored);
  return read(DB.jobs,seedJobs).filter(job=>job.ownerId===currentUser.id).length;
}
function hasActivePremium(){
  return Boolean(supabaseClient && Date.parse(currentUser?.premiumUntil || '')>Date.now());
}
function renderPlanSummary(){
  if (!currentUser) return;
  const premium=hasActivePremium();
  const status=$('#job-plan-status');
  status.textContent=premium
    ?`Premium active until ${new Date(currentUser.premiumUntil).toLocaleDateString()}.`
    :`${Math.max(0,5-getJobPostsUsed())} of 5 free lifetime job posts remaining. Premium is ₦10,000/month.`;
  $('#upgrade-premium-button').hidden=premium;
}
function openPremiumModal(){
  $('#premium-error').textContent='';
  $('#premium-local-notice').hidden=Boolean(supabaseClient);
  $('#premium-checkout-button').disabled=!supabaseClient;
  $('#premium-modal').hidden=false;
}
function renderAll(){ renderJobs(); renderApplied(); renderOwnerJobs(); renderPlanSummary(); }
function syncJobTypeFilter(){
  const filter=$('#type-filter');
  const selected=filter.value;
  const visibleJobs=getJobs().filter(job=>!localJobsOnly || job.isLocalJob);
  const jobTypes=[...new Set(['Full-time','Part-time','Contract',...visibleJobs.map(job=>job.jobType).filter(Boolean)])];
  filter.replaceChildren(new Option('Any type',''),...jobTypes.map(type=>new Option(type,type)));
  if (jobTypes.includes(selected)) filter.value=selected;
}
function filteredJobs(){
  const search=$('#search-input').value.trim().toLowerCase();
  const type=$('#type-filter').value;
  return getJobs().filter(job=>
    (!search || [job.title,job.company,job.location,job.jobType,job.description].join(' ').toLowerCase().includes(search)) &&
    (!type || job.jobType===type) && (!localJobsOnly || job.isLocalJob));
}
function renderJobs(){
  syncJobTypeFilter();
  const jobs=filteredJobs();
  if (!selectedJobId || !jobs.some(job=>job.id===selectedJobId)) selectedJobId=jobs[0]?.id || null;
  $('#job-list').innerHTML=jobs.length?jobs.map(job=>`
    <button class="job-card ${job.id===selectedJobId?'active':''}" data-job-id="${job.id}">
      <div class="job-card-head"><div class="company-logo" style="background:${companyColor(job.company)}">${escapeHtml(job.company.charAt(0).toUpperCase())}</div>
      <div class="job-card-copy"><h3>${escapeHtml(job.title)}</h3><p>${escapeHtml(job.company)} · ${escapeHtml(job.location)}</p></div><span class="job-card-time">${relativeTime(job.createdAt)}</span></div>
      <div class="job-card-meta"><span class="tag">${escapeHtml(job.jobType)}</span>${job.isLocalJob?'<span class="tag local-tag">Local</span>':''}${job.salary?`<span class="tag salary">${escapeHtml(job.salary)}</span>`:''}</div>
    </button>`).join(''):`<div class="empty-state"><div><h3>${localJobsOnly?'No local jobs found':'No matching jobs'}</h3><p>${localJobsOnly?'Try another search or check back later.':'Try changing your search or filters.'}</p></div></div>`;
  document.querySelectorAll('.job-card').forEach(card=>card.addEventListener('click',()=>{selectedJobId=card.dataset.jobId;renderJobs();}));
  renderJobDetail();
}
async function verifyPremiumCheckoutReturn(){
  const params=new URLSearchParams(location.search);
  const reference=params.get('reference') || params.get('trxref');
  if (!reference || params.get('premium')!=='success') return false;
  try {
    const {data,error}=await supabaseClient.functions.invoke('verify-premium-payment',{body:{reference}});
    if (error) throw error;
    if (!data?.premiumUntil) throw new Error('Premium activation could not be confirmed.');
    currentUser.premiumUntil=data.premiumUntil;
    history.replaceState(null,'',`${location.pathname}${location.hash}`);
    showToast('Premium activated. You can now post unlimited jobs.');
    return true;
  } catch (error) {
    console.error('Unable to verify Premium checkout:',error);
    showToast(`Premium verification failed: ${error.message || 'Please contact support.'}`);
    return false;
  }
}
function alreadyApplied(jobId){ return getApplications().some(app=>app.jobId===jobId && app.applicantId===currentUser.id); }
function renderJobDetail(){
  const job=getJobs().find(item=>item.id===selectedJobId);
  if (!job){ $('#job-detail').innerHTML='<div class="empty-state"><div><h3>Select a job</h3><p>Choose a listing to see the full details.</p></div></div>'; return; }
  const applied=alreadyApplied(job.id);
  let applyControl='';
  if (job.ownerId!==currentUser.id) {
    if (job.applyMethod==='site') applyControl=applied?'<button class="primary-button" disabled>Application sent ✓</button>':`<button class="primary-button" id="apply-button">Apply now <span>→</span></button>`;
    else if (job.applyMethod==='email') applyControl=`<a class="external-link" href="mailto:${escapeHtml(job.applyTarget)}">Apply via email</a>`;
    else {
      const externalUrl=safeExternalUrl(job.applyTarget);
      applyControl=externalUrl?`<a class="external-link" href="${escapeHtml(externalUrl)}" target="_blank" rel="noopener">Apply externally ↗</a>`:'<button class="external-link" type="button" disabled>Application link unavailable</button>';
    }
  }
  $('#job-detail').innerHTML=`
    <div class="detail-inner"><div class="detail-head"><div class="detail-company">
      <div class="company-logo" style="background:${companyColor(job.company)}">${escapeHtml(job.company.charAt(0).toUpperCase())}</div>
      <div><h2>${escapeHtml(job.title)}</h2><p>${escapeHtml(job.company)} · ${escapeHtml(job.location)}</p></div></div>
      <div class="detail-actions">${applyControl}<button class="save-button ${savedJobIds.has(job.id)?'saved':''}" id="save-button" aria-label="Save job">${savedJobIds.has(job.id)?'★':'☆'}</button></div></div>
      <div class="detail-tags"><span class="tag">${escapeHtml(job.jobType)}</span>${job.isLocalJob?'<span class="tag local-tag">Local job</span>':''}${job.salary?`<span class="tag salary">${escapeHtml(job.salary)}</span>`:''}</div>
      <div class="detail-section"><h3>About the role</h3><p>${escapeHtml(job.description)}</p></div>
      ${job.ownerId!==currentUser.id && job.applyMethod==='email'?`<div class="detail-section"><h3>How to apply</h3><p>Send your application to <strong>${escapeHtml(job.applyTarget)}</strong></p></div>`:''}</div>`;
  if ($('#apply-button')) $('#apply-button').addEventListener('click',()=>openApplyModal(job));
  $('#save-button').addEventListener('click',()=>{savedJobIds.has(job.id)?savedJobIds.delete(job.id):savedJobIds.add(job.id);write('hired_saved_jobs',[...savedJobIds]);renderJobDetail();});
}
['search-input','type-filter'].forEach(id=>$('#'+id).addEventListener(id==='search-input'?'input':'change',renderJobs));
$('#clear-filters').addEventListener('click',()=>{$('#search-input').value='';$('#type-filter').value='';renderJobs();});

function openApplyModal(job){
  if (job.ownerId===currentUser.id) return;
  const form=$('#apply-form'); form.reset(); form.elements.jobId.value=job.id;
  const isLocalJob=Boolean(job.isLocalJob);
  $('#apply-resume-field').hidden=isLocalJob;
  $('#apply-experience-field').hidden=!isLocalJob;
  $('#apply-message-field').hidden=isLocalJob;
  form.elements.experience.required=isLocalJob;
  form.elements.message.required=!isLocalJob;
  form.elements.name.value=currentUser.name||''; form.elements.email.value=currentUser.email||'';
  $('#apply-error').textContent=''; $('#apply-modal').hidden=false; form.elements.name.focus();
}
$('#apply-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const data=Object.fromEntries(new FormData(form).entries());
  const job=getJobs().find(item=>item.id===data.jobId);
  if (!data.name.trim() || !data.email.trim() || !data.phone.trim()) { $('#apply-error').textContent='Enter your name, email, and phone number.'; return; }
  if (!isValidEmail(data.email.trim())) { $('#apply-error').textContent='Enter a valid email address.'; return; }
  if (job?.isLocalJob && !data.experience.trim()) { $('#apply-error').textContent='Describe your relevant experience for this local job.'; return; }
  if (job && !job.isLocalJob && !data.message.trim()) { $('#apply-error').textContent='Add a short cover note before sending.'; return; }
  if (!job || job.ownerId===currentUser.id) { $('#apply-error').textContent='You cannot apply to a job you posted.'; return; }
  if (alreadyApplied(data.jobId)) { $('#apply-error').textContent='You have already applied to this job.'; return; }
  const cvFile=form.elements.resumeFile.files[0];
  const extension=cvFile?.name.split('.').pop().toLowerCase();
  const cvMimeTypes={
    pdf:'application/pdf',
    doc:'application/msword',
    docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  };
  const maxCvSize=supabaseClient?5*1024*1024:1024*1024;
  if (cvFile && !Object.prototype.hasOwnProperty.call(cvMimeTypes,extension)) {
    $('#apply-error').textContent='Upload your CV as a PDF or Word document.';
    return;
  }
  if (cvFile && cvFile.size>maxCvSize) {
    $('#apply-error').textContent=supabaseClient?'The CV must be 5 MB or smaller.':'The CV must be 1 MB or smaller in local mode.';
    return;
  }
  let resume='';
  let uploadedCvPath='';
  if (cvFile && supabaseClient) {
    uploadedCvPath=`${currentUser.id}/${job.id}/${uid('cv')}.${extension}`;
    try {
      const upload=await supabaseClient.storage.from('application-cvs').upload(uploadedCvPath,cvFile,{
        contentType:cvMimeTypes[extension],upsert:false
      });
      if (upload.error) throw upload.error;
      resume=uploadedCvPath;
    } catch (error) {
      $('#apply-error').textContent=error.message || 'Unable to upload your CV.';
      return;
    }
  } else if (cvFile) {
    try {
      resume=await readFileAsDataUrl(cvFile);
    } catch (error) {
      $('#apply-error').textContent=error.message || 'Unable to read your CV.';
      return;
    }
  }
  const experience=job.isLocalJob?data.experience.trim():'';
  const message=job.isLocalJob?'':data.message.trim();
  const application={
    job_id:data.jobId,applicant_id:currentUser.id,name:data.name.trim(),email:data.email.trim(),
    phone:data.phone.trim(),resume,experience,message
  };
  if (supabaseClient) {
    try {
      const result=await supabaseClient.from('applications').insert(application).select().single();
      if (result.error) {
        if (uploadedCvPath) await removeUploadedCv(uploadedCvPath);
        $('#apply-error').textContent=result.error.code==='23505'?'You have already applied to this job.':result.error.message;
        return;
      }
      remoteApplications.unshift(mapRemoteApplication(result.data));
    } catch (error) {
      if (uploadedCvPath) await removeUploadedCv(uploadedCvPath);
      $('#apply-error').textContent=error.message || 'Unable to send your application.';
      return;
    }
  } else {
    const applications=getApplications();
    applications.push({
      id:uid('application'),jobId:data.jobId,applicantId:currentUser.id,
      name:data.name.trim(),email:data.email.trim(),phone:data.phone.trim(),resume,
      experience,message,status:'New',createdAt:Date.now()
    });
    try {
      write(DB.applications,applications);
    } catch (error) {
      $('#apply-error').textContent='Unable to save this application locally. Try a smaller CV file or configure cloud storage.';
      return;
    }
  }
  $('#apply-modal').hidden=true; renderAll(); showToast('Application sent successfully');
});

function renderApplied(){
  const applications=getApplications().filter(app=>app.applicantId===currentUser.id);
  const jobs=getJobs();
  $('#applied-list').innerHTML=applications.length?applications.map(app=>{
    const job=jobs.find(item=>item.id===app.jobId);
    if (!job) return '';
    return `<article class="application-card"><div class="application-card-top"><div class="company-logo" style="background:${companyColor(job.company)}">${escapeHtml(job.company.charAt(0).toUpperCase())}</div><div><h3>${escapeHtml(job.title)}</h3><p>${escapeHtml(job.company)} · Applied ${relativeTime(app.createdAt)}</p></div><span class="status">${escapeHtml(app.status)}</span></div></article>`;
  }).join(''):`<div class="empty-state" style="grid-column:1/-1"><div><h3>No applications yet</h3><p>When you apply to a role, it will appear here.</p></div></div>`;
}

function renderOwnerJobs(){
  const jobs=getJobs().filter(job=>job.ownerId===currentUser.id);
  const applications=getApplications();
  $('#owner-jobs').innerHTML=jobs.length?jobs.map(job=>{
    const applicants=applications.filter(app=>app.jobId===job.id);
    return `<article class="owner-card"><div class="owner-card-head"><div><h3>${escapeHtml(job.title)}</h3><p>${escapeHtml(job.company)} · ${escapeHtml(job.location)}</p></div><div class="count">${applicants.length}<span> applicant${applicants.length===1?'':'s'}</span></div></div>
      ${applicants.length?applicants.map(app=>`
        <div class="applicant"><div class="applicant-avatar">${escapeHtml(app.name.charAt(0).toUpperCase())}</div><div><strong>${escapeHtml(app.name)}</strong><small>${escapeHtml(app.email)} · ${escapeHtml(app.phone || 'Phone not provided')} · Applied ${relativeTime(app.createdAt)}</small>${safeExternalUrl(app.resume)?`<small><a href="${escapeHtml(safeExternalUrl(app.resume))}" target="_blank" rel="noopener">Resume link</a></small>`:app.resume?`<button type="button" class="cv-download-button" data-app-id="${escapeHtml(app.id)}">Download CV</button>`:''}<p class="applicant-message">${job.isLocalJob?`<strong>Relevant experience:</strong> ${escapeHtml(app.experience || 'Not provided')}`:escapeHtml(app.message)}</p></div>
        <select class="applicant-status" data-app-id="${app.id}" aria-label="Applicant status"><option ${app.status==='New'?'selected':''}>New</option><option ${app.status==='Reviewed'?'selected':''}>Reviewed</option><option ${app.status==='Shortlisted'?'selected':''}>Shortlisted</option><option ${app.status==='Approved'?'selected':''}>Approved</option></select></div>`).join(''):'<div class="empty-state" style="min-height:120px"><p>No applications yet.</p></div>'}
    </article>`;
  }).join(''):`<div class="empty-state" style="grid-column:1/-1"><div><h3>You haven't posted any jobs</h3><p>Post your first role and start receiving applications.</p></div></div>`;
  document.querySelectorAll('.applicant-status').forEach(select=>select.addEventListener('change',async ()=>{
    const apps=getApplications();
    const application=apps.find(item=>item.id===select.dataset.appId);
    if (!application) return;
    if (supabaseClient) {
      try {
        const result=await supabaseClient.from('applications').update({status:select.value}).eq('id',application.id);
        if (result.error) throw result.error;
      } catch (error) { showRemoteError(error); select.value=application.status; return; }
    }
    application.status=select.value;
    if (!supabaseClient) write(DB.applications,apps);
    showToast('Applicant status updated');
  }));
  document.querySelectorAll('.cv-download-button').forEach(button=>button.addEventListener('click',async ()=>{
    const application=getApplications().find(item=>item.id===button.dataset.appId);
    if (!application || !application.resume) return;
    if (application.resume.startsWith('data:')) {
      const link=document.createElement('a');
      link.href=application.resume;
      link.download='applicant-cv';
      link.click();
      return;
    }
    if (!supabaseClient) {
      showToast('This CV is unavailable in local mode.');
      return;
    }
    const cvWindow=window.open('about:blank','_blank');
    if (!cvWindow) {
      showToast('Allow pop-ups to download this CV.');
      return;
    }
    cvWindow.opener=null;
    button.disabled=true;
    try {
      const result=await supabaseClient.storage.from('application-cvs')
        .createSignedUrl(application.resume,60,{download:true});
      if (result.error) throw result.error;
      cvWindow.location.href=result.data.signedUrl;
    } catch (error) {
      cvWindow.close();
      showToast(`Unable to open CV: ${error.message || 'Please try again.'}`);
    } finally {
      button.disabled=false;
    }
  }));
}

async function openJobModal(isLocalJob=false){
  if (supabaseClient) {
    try {
      const result=await supabaseClient.from('job_posting_entitlements')
        .select('job_posts_used,premium_until').eq('user_id',currentUser.id).maybeSingle();
      const entitlement=throwOnSupabaseError(result);
      currentUser.jobPostsUsed=Number(entitlement?.job_posts_used || 0);
      currentUser.premiumUntil=entitlement?.premium_until || '';
      renderPlanSummary();
    } catch (error) {
      showRemoteError(error);
      return;
    }
  }
  if (!hasActivePremium() && getJobPostsUsed()>=5) { openPremiumModal(); return; }
  $('#job-form').reset();
  $('#job-form').elements.isLocalJob.checked=isLocalJob;
  $('#apply-target-field').hidden=true;
  $('#custom-job-type-field').hidden=true;
  $('#job-form').elements.customJobType.required=false;
  $('#job-error').textContent='';
  $('#post-title').textContent=isLocalJob?'Post a local job':'Post a job';
  $('#post-eyebrow').textContent=isLocalJob?'LOCAL OPPORTUNITY · AVAILABLE TO EVERY ACCOUNT':'NEW OPPORTUNITY · AVAILABLE TO EVERY ACCOUNT';
  $('#job-modal').hidden=false;
  $('#job-form').elements.title.focus();
}
$('#post-job-button').addEventListener('click',()=>openJobModal());
$('#post-job-button-2').addEventListener('click',()=>openJobModal());
$('#post-local-job-button').addEventListener('click',()=>openJobModal(true));
$('#post-local-job-button-2').addEventListener('click',()=>openJobModal(true));
$('#upgrade-premium-button').addEventListener('click',openPremiumModal);
$('#premium-checkout-button').addEventListener('click',async event=>{
  const button=event.currentTarget;
  const error=$('#premium-error');
  button.disabled=true;
  error.textContent='';
  try {
    if (!supabaseClient) throw new Error('Sign in with a cloud account to start Premium checkout.');
    const {data,error}=await supabaseClient.functions.invoke('initialize-premium-checkout');
    if (error) throw error;
    if (!data?.authorizationUrl) throw new Error('Paystack did not return a checkout link.');
    location.assign(data.authorizationUrl);
  } catch (checkoutError) {
    error.textContent=checkoutError.message || 'Unable to start checkout. Please try again.';
    button.disabled=false;
  }
});
$('#apply-method').addEventListener('change',event=>{
  const field=$('#apply-target-field');
  const label=$('#apply-target-label');
  field.hidden=event.target.value==='site';
  label.textContent=event.target.value==='email'?'Application email':'Application URL';
  $('#job-form').elements.applyTarget.placeholder=event.target.value==='email'?'careers@company.com':'https://';
});
$('#job-type').addEventListener('change',event=>{
  const isCustom=event.target.value==='other';
  $('#custom-job-type-field').hidden=!isCustom;
  $('#job-form').elements.customJobType.required=isCustom;
  if (isCustom) $('#job-form').elements.customJobType.focus();
});

$('#job-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if (!hasActivePremium() && getJobPostsUsed()>=5) {
    $('#job-error').textContent='Your 5 free lifetime job posts have been used. Upgrade to Premium to publish more.';
    openPremiumModal();
    return;
  }
  const postsUsedBefore=getJobPostsUsed();
  const form=event.currentTarget;
  const data=Object.fromEntries(new FormData(form).entries());
  if (!data.title.trim() || !data.company.trim() || !data.location.trim() || !data.description.trim()) { $('#job-error').textContent='Complete all required job fields.'; return; }
  if (data.jobType==='other' && !data.customJobType.trim()) { $('#job-error').textContent='Describe what kind of job you are posting.'; return; }
  if (data.applyMethod!=='site' && !data.applyTarget.trim()) { $('#job-error').textContent=data.applyMethod==='email'?'Enter an application email.':'Enter an external application URL.'; return; }
  if (data.applyMethod==='email' && !isValidEmail(data.applyTarget.trim())) { $('#job-error').textContent='Enter a valid application email.'; return; }
  if (data.applyMethod==='link' && !safeExternalUrl(data.applyTarget.trim())) { $('#job-error').textContent='Enter a valid application URL beginning with http:// or https://.'; return; }
  const normalizedApplyTarget=data.applyMethod==='link'
    ?safeExternalUrl(data.applyTarget.trim())
    :data.applyMethod==='email'?data.applyTarget.trim().toLowerCase():'';
  const job={
    ownerId:currentUser.id,title:data.title.trim(),company:data.company.trim(),
    location:data.location.trim(),
    jobType:data.jobType==='other'?data.customJobType.trim():data.jobType,
    isLocalJob:data.isLocalJob==='on',salary:data.salary.trim(),
    description:data.description.trim(),applyMethod:data.applyMethod,applyTarget:normalizedApplyTarget,createdAt:Date.now()
  };
  if (supabaseClient) {
    try {
      const result=await supabaseClient.from('jobs').insert({
        owner_id:job.ownerId,title:job.title,company:job.company,location:job.location,
        job_type:job.jobType,salary:job.salary,description:job.description,
        apply_method:job.applyMethod,apply_target:job.applyTarget,is_local:job.isLocalJob
      }).select().single();
      if (result.error) {
        if (result.error.message?.includes('PREMIUM_REQUIRED')) {
          $('#job-error').textContent='Your 5 free lifetime job posts have been used. Upgrade to Premium to publish more.';
          openPremiumModal();
          return;
        }
        throw result.error;
      }
      const savedJob=mapRemoteJob(result.data);
      remoteJobs.unshift(savedJob);
      currentUser.jobPostsUsed=(Number(currentUser.jobPostsUsed)||0)+1;
      selectedJobId=savedJob.id;
    } catch (error) { $('#job-error').textContent=error.message || 'Unable to publish job.'; return; }
  } else {
    const jobs=getJobs();
    job.id=uid('job');
    jobs.unshift(job);
    write(DB.jobs,jobs);
    currentUser.jobPostsUsed=postsUsedBefore+1;
    write(`hired_job_posts_used_${currentUser.id}`,currentUser.jobPostsUsed);
    selectedJobId=jobs[0].id;
  }
  $('#job-modal').hidden=true;
  renderAll();
  location.hash=job.isLocalJob?'#localjobs':'#jobs';
  showToast('Job published');
});

document.querySelectorAll('[data-close]').forEach(button=>button.addEventListener('click',()=>{
  document.getElementById(button.dataset.close).hidden=true;
}));
document.querySelectorAll('.modal-backdrop').forEach(backdrop=>backdrop.addEventListener('click',event=>{
  if (event.target===backdrop) backdrop.hidden=true;
}));
document.addEventListener('keydown',event=>{
  if (event.key==='Escape') document.querySelectorAll('.modal-backdrop').forEach(modal=>modal.hidden=true);
});

function showToast(message){
  const toast=$('#toast');
  toast.textContent=message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer=setTimeout(()=>toast.classList.remove('show'),2600);
}

if (supabaseClient) {
  $('#cloud-warning').hidden=true;
  authGate.hidden=true;
  $('#session-loading').hidden=false;
  updateGoogleProviderAvailability();
  supabaseClient.auth.getSession().then(async ({data,error})=>{
    if (error) { showAuth(); showRemoteError(error); return; }
    if (!data.session) { showAuth(); return; }
    try { await activateRemoteUser(data.session.user); }
    catch (cloudError) {
      showRemoteError(cloudError);
      if (currentUser) showApp();
      else showAuth();
    }
  }).catch(error=>{showAuth();showRemoteError(error);});
} else {
  $('#session-loading').hidden=true;
  $('#cloud-warning').hidden=false;
  updateGoogleProviderAvailability();
  initData();
  if (currentUser) showApp(); else showAuth();
}