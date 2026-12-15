/* Advanced family-tree controller. Reuses the existing page shell and visual system. */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const config = window.FAMILY_TREE_CONFIG || {};
  const configured = Boolean(config.url && config.publishableKey && !config.url.includes('YOUR_PROJECT_REF') && !config.publishableKey.includes('YOUR_KEY'));
  const db = configured ? window.supabase.createClient(config.url, config.publishableKey, {
    auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
  }) : null;
  const relationEngine = window.FamilyTreeRelationshipEngine;
  const backupTools = window.FamilyTreeBackupTools;

  const state = {
    session: null,
    user: null,
    trees: [],
    tree: null,
    role: null,
    people: [],
    links: [],
    members: [],
    events: [],
    media: [],
    tags: [],
    selected: null,
    editing: null,
    mode: 'all',
    zoom: 1,
    collapsed: new Set(),
    highlightIds: new Set(),
    highlightLinks: new Set(),
    authMode: 'signin',
    channel: null,
    schemaReady: false,
    graph: null,
    loading: false
  };

  const PARENT_TYPES = new Set(['parent', 'adoptive_parent', 'stepparent', 'foster_parent', 'guardian', 'unknown_parent']);
  const SYMMETRIC_TYPES = new Set(['spouse', 'former_spouse']);
  const TYPE_LABELS = {
    parent: 'Biological parent',
    adoptive_parent: 'Adoptive parent',
    stepparent: 'Stepparent',
    foster_parent: 'Foster parent',
    guardian: 'Guardian',
    unknown_parent: 'Unknown parent',
    spouse: 'Spouse',
    former_spouse: 'Former spouse'
  };
  const QUICK_RELATIONS = {
    father: { type: 'parent', gender: 'male', direction: 'parent' },
    mother: { type: 'parent', gender: 'female', direction: 'parent' },
    brother: { type: 'sibling', gender: 'male' },
    sister: { type: 'sibling', gender: 'female' },
    spouse: { type: 'spouse', direction: 'spouse' },
    son: { type: 'child', gender: 'male', direction: 'child' },
    daughter: { type: 'child', gender: 'female', direction: 'child' },
    adoptive_parent: { type: 'adoptive_parent', direction: 'parent' },
    adopted_child: { type: 'adoptive_parent', direction: 'child' },
    stepparent: { type: 'stepparent', direction: 'parent' },
    guardian: { type: 'guardian', direction: 'parent' }
  };

  function text(id, value) { if ($(id)) $(id).textContent = value || ''; }
  function safe(value) { return value == null ? '' : String(value); }
  function editable() { return ['owner', 'administrator', 'editor', 'contributor'].includes(state.role); }
  function admin() { return ['owner', 'administrator'].includes(state.role); }
  function activePeople() { return state.people.filter(person => !person.deleted_at); }
  function notify(message, kind = '') {
    const notice = $('notice');
    if (!notice) return;
    notice.className = `notice ${kind}`;
    notice.textContent = message;
  }
  function showError(error) {
    console.error(error);
    notify(error?.message || 'Something went wrong. Check the Supabase setup and browser console.', 'error');
  }
  function isSchemaError(error) {
    return error?.code === 'PGRST205' || error?.code === 'PGRST204' || /family_trees|deleted_at|birth_precision|family_events|media_assets/i.test(error?.message || '');
  }
  function requireSchema(error) {
    if (isSchemaError(error)) {
      state.schemaReady = false;
      notify('Run migrations 001 through 005, then the two dated hardening migrations in Supabase before using the advanced features.', 'error');
    }
    showError(error);
  }

  async function fetchPaged(makeQuery, pageSize = 1000) {
    const rows = [];
    for (let offset = 0; ; offset += pageSize) {
      const result = await makeQuery().range(offset, offset + pageSize - 1);
      if (result.error) throw result.error;
      rows.push(...(result.data || []));
      if (!result.data || result.data.length < pageSize) return rows;
    }
  }

  function injectStyles() {
    const style = document.createElement('style');
    style.textContent = `
      .advanced-fields{display:grid;gap:9px;border-top:1px solid #294149;margin-top:5px;padding-top:10px}
      .advanced-fields label{display:grid;gap:5px}.advanced-fields input,.advanced-fields select,.advanced-fields textarea{width:100%}
      .search-results button,.tool-list button{display:block;width:100%;text-align:left;margin:5px 0}
      .relationship-card,.timeline-item,.health-item,.stat-card{border-top:1px solid #294149;padding:10px 0}
      .stat-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.stat-card strong{display:block;font-size:22px;color:#83efd9}
      .health-ok{color:#81efcf}.health-warn{color:#ffd08a}.health-error{color:#ff9d9d}
      .person.path-highlight{outline:3px solid #ffd27e;outline-offset:3px}.path-highlight{stroke:#ffd27e!important;stroke-width:4!important}
      .mini-map{position:absolute;right:15px;bottom:15px;width:170px;height:110px;background:#081b22dd;border:1px solid #345158;border-radius:10px;z-index:4;overflow:hidden;padding:5px}
      .mini-map .mini-node{position:absolute;width:5px;height:5px;border-radius:1px;background:#62d9c3}.mini-map button{position:absolute;right:3px;top:3px;padding:2px 5px;font-size:10px;z-index:2}
      .tool-row{display:flex;gap:5px;flex-wrap:wrap;margin:6px 0}.tool-row button{margin:0!important}
      .rtl{direction:rtl;text-align:right}.copy-token{overflow-wrap:anywhere;color:#83efd9}
      @media(max-width:650px){.mini-map{width:125px;height:82px}.stat-grid{grid-template-columns:1fr 1fr}}
    `;
    document.head.append(style);
  }

  function makeButton(label, handler, className = '') {
    const button = document.createElement('button');
    button.textContent = label;
    button.className = className;
    button.type = 'button';
    button.addEventListener('click', handler);
    return button;
  }

  function addSidebarButton(id, label, handler) {
    if ($(id)) return $(id);
    const button = makeButton(label, handler);
    button.id = id;
    $('notice')?.before(button);
    return button;
  }

  function dashboardHeading(panel, title, description) {
    panel.replaceChildren(Object.assign(document.createElement('h2'),{textContent:title}), Object.assign(document.createElement('p'),{className:'muted',textContent:description}));
  }
  function dashboardSection(panel,title) {
    const section=document.createElement('section'); section.className='relationship-card';
    section.append(Object.assign(document.createElement('h3'),{textContent:title})); panel.append(section); return section;
  }
  function upcomingBirthdays() {
    const now=new Date(), today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
    return activePeople().filter(p=>!p.death && p.living_status!=='deceased').flatMap(p=>{
      const match=safe(p.birth).match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if(!match) return [];
      const month=Number(match[2])-1, day=Number(match[3]);
      const original=new Date(Number(match[1]),month,day);
      if(original.getMonth()!==month || original.getDate()!==day) return [];
      let next=new Date(today.getFullYear(),month,day);
      if(next<today) next=new Date(today.getFullYear()+1,month,day);
      const days=Math.round((next-today)/86400000);
      return days<=30?[{person:p,days,next}]:[];
    }).sort((a,b)=>a.days-b.days);
  }
  function openDashboardPerson(person) {
    state.selected=person.id; state.mode='all';
    document.querySelectorAll('[data-mode]').forEach(button=>button.classList.toggle('on',button.dataset.mode==='all'));
    render(); document.querySelector('#tree .person.active')?.scrollIntoView({block:'center',inline:'center'});
  }
  function showDashboard() {
    if(!state.user) return showAuth();
    const panel=$('detail'); dashboardHeading(panel,'Your dashboard','Your private family archives and recent activity.');
    const archives=dashboardSection(panel,'Family archives');
    for(const tree of state.trees) archives.append(makeButton(tree.name+(tree.id===state.tree?.id?' · current':''),async()=>{try{await loadTree(tree.id);showDashboard();}catch(error){showError(error);}}));
    archives.append(makeButton('Manage archives',renderArchives));
    if(!state.tree) return;
    const stats=dashboardSection(panel,'Current archive');
    const grid=document.createElement('div');grid.className='stat-grid';
    for(const [label,value] of [['People',activePeople().length],['Relationships',state.links.filter(l=>!l.deleted_at).length],['Memories',state.media.filter(m=>!m.deleted_at).length],['Events',state.events.filter(e=>!e.deleted_at).length]]) {
      const card=document.createElement('div');card.className='stat-card';card.append(Object.assign(document.createElement('strong'),{textContent:value}),Object.assign(document.createElement('span'),{textContent:label}));grid.append(card);
    }
    stats.append(grid,makeButton('More statistics',showStatistics));
    const recent=dashboardSection(panel,'Recently added relatives');
    const people=activePeople().slice().sort((a,b)=>safe(b.created_at).localeCompare(safe(a.created_at))).slice(0,8);
    for(const person of people) recent.append(makeButton(person.name,()=>openDashboardPerson(person)));
    if(!people.length) recent.append('No relatives recorded yet.');
    const birthdays=dashboardSection(panel,'Birthdays in the next 30 days');
    const upcoming=upcomingBirthdays();
    for(const item of upcoming) birthdays.append(makeButton(item.person.name+' · '+(item.days===0?'Today':item.next.toLocaleDateString(undefined,{month:'short',day:'numeric'})),()=>openDashboardPerson(item.person)));
    if(!upcoming.length) birthdays.append('No upcoming birthdays with complete recorded dates.');
    panel.append(makeButton('Open notifications',()=>showNotifications().catch(showError)));
  }
  let notificationBusy=false, notificationScope='', notificationItems=[];
  function notificationKey() { return state.user && state.tree ? 'family-notifications-v1:'+state.user.id+':'+state.tree.id : ''; }
  function notificationReads() {
    try { return JSON.parse(localStorage.getItem(notificationKey())||'{}')||{}; } catch { return {}; }
  }
  function markNotifications(ids) {
    const key=notificationKey(); if(!key)return;
    const reads=notificationReads(); for(const id of ids) reads[id]=Date.now();
    for(const id of Object.keys(reads)) if(reads[id]<Date.now()-90*86400000) delete reads[id];
    try { localStorage.setItem(key,JSON.stringify(reads)); } catch { notify('Could not save read status on this device.','error'); }
    updateNotificationBadge();
  }
  function updateNotificationBadge() {
    const button=$('notificationsNav'); if(!button)return;
    const reads=notificationReads(), count=notificationScope===notificationKey()?notificationItems.filter(item=>!reads[item.id]).length:0;
    button.textContent=count?'Notifications ('+count+')':'Notifications';
  }
  async function refreshNotifications() {
    const scope=notificationKey(); if(!scope||notificationBusy)return;
    notificationBusy=true;
    const treeId=state.tree.id, items=[];
    try {
      for(const item of upcomingBirthdays()) items.push({id:'birthday:'+item.person.id+':'+item.next.getFullYear(),label:item.person.name+' · '+(item.days===0?'Birthday today':'Birthday in '+item.days+' days'),action:()=>openDashboardPerson(item.person)});
      if(admin()) {
        const [claims,connections]=await Promise.all([
          db.from('profile_claims').select('id,status,created_at').eq('tree_id',treeId).eq('status','pending'),
          db.from('tree_connections').select('id,status,created_at').eq('target_tree_id',treeId).eq('status','pending')
        ]);
        if(claims.error||connections.error) throw Error('Unable to refresh administrative notifications.');
        for(const claim of claims.data||[]) items.push({id:'claim:'+claim.id,label:'Pending profile claim',action:()=>showClaims().catch(showError)});
        for(const connection of connections.data||[]) items.push({id:'connection:'+connection.id,label:'Incoming tree connection request',action:()=>openConnections()});
      }
      if(notificationKey()!==scope)return;
      notificationScope=scope;notificationItems=items;updateNotificationBadge();
    } finally { notificationBusy=false; }
  }
  async function showNotifications() {
    if(!state.user)return showAuth();
    const panel=$('detail'), scope=notificationKey();
    dashboardHeading(panel,'Notifications','Birthday reminders and pending requests. Read status is saved on this browser.');
    const section=dashboardSection(panel,'Current notifications');
    section.append('Checking notifications…');
    let failed=false;
    try { await refreshNotifications(); } catch { failed=true; }
    if(notificationKey()!==scope||!section.isConnected)return;
    section.replaceChildren(Object.assign(document.createElement('h3'),{textContent:'Current notifications'}));
    panel.append(makeButton('Refresh',()=>showNotifications().catch(showError)),makeButton('Mark all as read',()=>{markNotifications(notificationItems.map(i=>i.id));showNotifications().catch(showError);}),makeButton('Dashboard',showDashboard));
    if(failed)section.append('Some notifications could not be refreshed. Try again.');
    const reads=notificationReads(), items=notificationScope===scope?notificationItems:[];
    for(const item of items) {
      const row=document.createElement('div');row.className='relationship-card';
      row.append(makeButton((reads[item.id]?'':'Unread · ')+item.label,()=>{markNotifications([item.id]);item.action();}));
      if(!reads[item.id])row.append(makeButton('Mark as read',()=>{markNotifications([item.id]);showNotifications().catch(showError);}));
      section.append(row);
    }
    if(!items.length&&!failed)section.append('No current notifications.');
  }

  function ensureAdvancedFields() {
    const form = $('personForm');
    if (!form || $('advancedPersonFields')) return;
    const fields = document.createElement('div');
    fields.id = 'advancedPersonFields';
    fields.className = 'advanced-fields';
    fields.innerHTML = `
      <label>Dhivehi name<input id="dhivehiName" class="rtl" maxlength="160"></label>
      <label>Alternative names<input id="alternativeNames" maxlength="500" placeholder="Separate names with commas"></label>
      <label>Nickname<input id="nickname" maxlength="80"></label>
      <label>Gender<select id="gender"><option value="">Not recorded</option><option value="female">Female</option><option value="male">Male</option><option value="nonbinary">Non-binary</option><option value="unknown">Unknown</option></select></label>
      <label>Birth date precision<select id="birthPrecision"><option value="unknown">Unknown</option><option value="exact">Exact</option><option value="year">Year only</option><option value="approximate">Approximate</option><option value="before">Before</option><option value="after">After</option></select></label>
      <label>Birthplace<input id="birthPlace" maxlength="160"></label>
      <label>Nationality<input id="nationality" maxlength="100"></label>
      <label>Atoll<input id="atoll" maxlength="100"></label>
      <label>Current island<input id="currentIsland" maxlength="100"></label>
      <label>Current house name<input id="currentHouseName" maxlength="160"></label>
      <label>Historical house names<textarea id="historicalHouseNames" rows="2" maxlength="1000"></textarea></label>
      <label>Occupation<input id="occupation" maxlength="160"></label>
      <label>Education<input id="education" maxlength="300"></label>
      <label>Personal notes<textarea id="notes" rows="2" maxlength="2000"></textarea></label>
      <label>Living status<select id="livingStatus"><option value="unknown">Unknown</option><option value="living">Living</option><option value="deceased">Deceased</option></select></label>
      <label>Privacy<select id="privacyLevel"><option value="family">Family members</option><option value="private">Private to admins</option><option value="public">All tree members</option></select></label>`;
    $('relationLabel')?.before(fields);
  }

  function ensureDialogs() {
    ensureAdvancedFields();
    const relationOptions = [
      ['','None / independent'],['parent','Biological parent of selected'],['child','Biological child of selected'],['adoptive_parent','Adoptive parent of selected'],['stepparent','Stepparent of selected'],['foster_parent','Foster parent of selected'],['guardian','Guardian of selected'],['former_spouse','Former spouse of selected'],['spouse','Spouse of selected'],['sibling','Sibling of selected']
    ];
    if ($('relation')) $('relation').innerHTML = relationOptions.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
    if ($('linkType')) $('linkType').innerHTML = relationOptions.filter(([value]) => value && value !== 'sibling' && value !== 'child').map(([value, label]) => `<option value="${value}">${label.replace(' selected','')}</option>`).join('') + '<option value="child">Selected person is biological child of</option>';

    const authActions = document.querySelector('#authForm .dialog-actions');
    if (authActions && !$('forgotPassword')) authActions.prepend(makeButton('Forgot password', forgotPassword));
    if (authActions && !$('changePassword')) { const button = makeButton('Change password', () => changePassword()); button.id = 'changePassword'; button.classList.add('hidden'); authActions.prepend(button); }
    if (authActions && !$('deleteAccount')) { const button = makeButton('Delete account', deleteAccount, 'danger'); button.id = 'deleteAccount'; button.classList.add('hidden'); authActions.prepend(button); }

    addSidebarButton('dashboardNav', 'Dashboard', showDashboard);
    addSidebarButton('notificationsNav', 'Notifications', () => showNotifications().catch(showError));
    addSidebarButton('relationshipNav', 'Relationship calculator', openCalculator);
    addSidebarButton('statisticsNav', 'Family statistics', showStatistics);
    addSidebarButton('healthNav', 'Tree health check', showHealth);
    addSidebarButton('myProfileNav', 'Find my profile', findMyProfile);
    addSidebarButton('fullscreenNav', 'Full screen', toggleFullscreen);
    addSidebarButton('recycleNav', 'Recycle bin', showRecycleBin);
    addSidebarButton('connectionsNav', 'Tree connections', openConnections);

    const toolbar = document.querySelector('.toolbar');
    if (toolbar && !$('fitTree')) {
      toolbar.append(makeButton('Fit', fitTree), makeButton('Mini-map', toggleMiniMap), makeButton('Expand branch', expandSelected));
    }

    if (!$('calculatorDialog')) document.body.append(createCalculatorDialog());
    if (!$('eventDialog')) document.body.append(createEventDialog());
    if (!$('mediaDialog')) document.body.append(createMediaDialog());
    if (!$('toolDialog')) document.body.append(createToolDialog());
    if (!$('exportDialog')) document.body.append(createExportDialog());
    if (!$('connectionsDialog')) document.body.append(createConnectionsDialog());
  }

  function createCalculatorDialog() {
    const dialog = document.createElement('dialog'); dialog.id = 'calculatorDialog';
    dialog.innerHTML = `<form id="calculatorForm" class="modal-form"><h2>Relationship calculator</h2><label>First person<select id="calcA"></select></label><label>Second person<select id="calcB"></select></label><div id="calcResult" class="relationship-card muted">Select two people.</div><div class="dialog-actions"><button type="button" id="calcClose">Close</button><button class="primary">Calculate</button></div></form>`;
    return dialog;
  }
  function createEventDialog() {
    const dialog = document.createElement('dialog'); dialog.id = 'eventDialog';
    dialog.innerHTML = `<form id="eventForm" class="modal-form"><h2>Family event</h2><label>Event type<select id="eventType"><option value="birth">Birth</option><option value="death">Death</option><option value="marriage">Marriage</option><option value="divorce">Divorce</option><option value="education">Education</option><option value="employment">Employment</option><option value="relocation">Relocation</option><option value="historical">Historical</option><option value="custom">Custom</option></select></label><label>Title<input id="eventTitle" required maxlength="160"></label><label>Date or year<input id="eventDate" maxlength="40"></label><label>Date precision<select id="eventPrecision"><option value="unknown">Unknown</option><option value="exact">Exact</option><option value="year">Year only</option><option value="approximate">Approximate</option></select></label><label>Location<input id="eventLocation" maxlength="160"></label><label>Description<textarea id="eventDescription" rows="3" maxlength="2000"></textarea></label><label>Source<input id="eventSource" maxlength="300"></label><div id="eventError" class="error"></div><div class="dialog-actions"><button type="button" id="eventClose">Cancel</button><button class="primary">Save event</button></div></form>`;
    return dialog;
  }
  function createMediaDialog() {
    const dialog = document.createElement('dialog'); dialog.id = 'mediaDialog';
    dialog.innerHTML = `<form id="mediaForm" class="modal-form"><h2>Family memories</h2><p class="muted">Private files are stored in Supabase Storage and are only available to authorized tree members.</p><label>Files<input id="mediaFiles" type="file" multiple accept="image/png,image/jpeg,image/webp,application/pdf,audio/mpeg,audio/wav"></label><label>Caption<input id="mediaCaption" maxlength="300"></label><label>Location<input id="mediaLocation" maxlength="160"></label><label>Date or year<input id="mediaDate" maxlength="40"></label><div id="mediaError" class="error"></div><div class="dialog-actions"><button type="button" id="mediaClose">Cancel</button><button class="primary">Upload</button></div></form>`;
    return dialog;
  }
  function createToolDialog() {
    const dialog = document.createElement('dialog'); dialog.id = 'toolDialog';
    dialog.innerHTML = `<form class="modal-form"><h2>Family tools</h2><p class="muted">These checks are advisory. Unusual family circumstances are not automatically treated as errors.</p><div id="toolContent"></div><div class="dialog-actions"><button type="button" id="toolClose">Close</button></div></form>`;
    return dialog;
  }
  function createExportDialog() {
    const dialog = document.createElement('dialog'); dialog.id = 'exportDialog';
    dialog.innerHTML = `<form class="modal-form"><h2>Export family archive</h2><p class="muted">Exports include only records visible to your current account. Private records remain excluded.</p><div class="tool-list"><button type="button" id="exportJson">JSON metadata backup</button><button type="button" id="exportZip">ZIP backup with media</button><button type="button" id="exportGedcom">GEDCOM genealogy file</button><button type="button" id="exportCsv">CSV people directory</button><button type="button" id="exportSvg">SVG family tree</button><button type="button" id="exportPng">High-resolution PNG</button><button type="button" id="exportPdf">PDF via browser print</button><button type="button" id="exportPrint">Print family tree</button></div><div class="dialog-actions"><button type="button" id="exportClose">Close</button></div></form>`;
    return dialog;
  }
  function createConnectionsDialog() {
    const dialog = document.createElement('dialog'); dialog.id = 'connectionsDialog';
    dialog.innerHTML = `<form id="connectionsForm" class="modal-form"><h2>Tree connections</h2><p class="muted">Connect two independently owned archives without sharing private profiles automatically. Both tree administrators review the connection.</p><label>Target tree ID<input id="connectionTarget" required placeholder="Paste the target tree UUID"></label><label>Message<textarea id="connectionMessage" rows="2" maxlength="1000"></textarea></label><div id="connectionError" class="error"></div><div class="dialog-actions"><button type="button" id="connectionsClose">Close</button><button class="primary">Request connection</button></div><div id="connectionsList"></div></form>`;
    return dialog;
  }

  let authGeneration = 0, archiveLoad = null, treeGeneration = 0;
  function setSignedOut() {
    authGeneration++; treeGeneration++; archiveLoad = null; state.graph = null; state.editing = null; state.highlightIds.clear(); state.highlightLinks.clear(); state.collapsed.clear(); document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    notificationScope=''; notificationItems=[]; if ($('notificationsNav')) $('notificationsNav').textContent='Notifications';
    if (state.channel && db) { const channel = state.channel; state.channel = null; setTimeout(() => db.removeChannel(channel).catch(() => {}), 0); }
    if ($('account')) $('account').textContent = 'Sign in';
    state.session = state.user = state.tree = state.role = null;
    state.trees = state.people = state.links = state.members = state.events = state.media = state.tags = [];
    state.selected = null; state.schemaReady = false;
    if ($('search')) $('search').disabled = true;
    if ($('addPerson')) $('addPerson').disabled = true;
    if ($('membersNav')) $('membersNav').classList.add('hidden');
    if ($('connectionsNav')) $('connectionsNav').classList.add('hidden');
    if ($('tree')) $('tree').replaceChildren(Object.assign(document.createElement('div'), { className: 'empty', textContent: configured ? 'Sign in to open your family archive.' : 'Add your Supabase settings to connect this archive.' }));
    if ($('detail')) $('detail').innerHTML = '<h2>Family profile</h2><p>Select a person to explore their relationships.</p>';
    notify(configured ? 'Sign in to connect your family archive.' : 'Set the URL and publishable key in supabase-config.js.', configured ? '' : 'error');
  }

  function showAuth(mode = 'signin') {
    state.authMode = mode;
    $('authTitle').textContent = mode === 'signup' ? 'Create account' : mode === 'reset' ? 'Set a new password' : 'Sign in';
    $('authDescription').textContent = mode === 'reset' ? 'Choose a new password for your account.' : 'Use your Supabase account to access family trees shared with you.';
    $('authSubmit').textContent = mode === 'signup' ? 'Create account' : mode === 'reset' ? 'Update password' : 'Sign in';
    $('authSwitch').textContent = mode === 'signup' ? 'I already have an account' : 'Create account';
    $('displayNameLabel').classList.toggle('hidden', mode !== 'signup');
    $('email').classList.toggle('hidden', mode === 'reset');
    $('password').value = '';
    $('email').disabled = mode === 'reset';
    $('authSubmit').classList.remove('hidden'); $('authSwitch').classList.toggle('hidden', mode === 'reset'); $('signOut').classList.add('hidden'); $('changePassword').classList.add('hidden'); $('deleteAccount')?.classList.add('hidden');
    $('authError').textContent = '';
    if (!$('authDialog').open) $('authDialog').showModal();
  }
  function showAccount() {
    $('authTitle').textContent = 'Your account'; $('authDescription').textContent = state.user.email || 'Signed-in account';
    $('displayNameLabel').classList.add('hidden'); $('email').value = state.user.email || ''; $('email').disabled = true; $('password').disabled = false; $('password').value = '';
    $('authSubmit').classList.add('hidden'); $('authSwitch').classList.add('hidden'); $('signOut').classList.remove('hidden'); $('changePassword').classList.remove('hidden'); $('authError').textContent = ''; if (!$('authDialog').open) $('authDialog').showModal();
    $('deleteAccount')?.classList.remove('hidden');
  }
  async function changePassword() { const password = $('password').value; if (password.length < 8) { $('authError').textContent = 'Use at least 8 characters for a new password.'; return; } const result = await db.auth.updateUser({ password }); $('authError').textContent = result.error ? result.error.message : 'Password changed successfully.'; if (!result.error) $('password').value = ''; }
  async function deleteAccount() {
    if (!state.user?.email || !confirm('Delete this account? Records in trees you do not own will be preserved and attributed to their tree owner. Owned trees must be transferred or removed first.')) return;
    const confirmation = prompt(`Type ${state.user.email} to confirm permanent account deletion.`);
    if (confirmation !== state.user.email) { $('authError').textContent = 'Account deletion cancelled: the email did not match.'; return; }
    $('authError').textContent = 'Deleting account…';
    const result = await db.rpc('delete_my_account', { p_confirmation: confirmation });
    if (result.error) { $('authError').textContent = result.error.message; return; }
    await db.auth.signOut({ scope: 'local' }).catch(() => {});
    $('authDialog').close(); setSignedOut();
  }
  async function forgotPassword() {
    if (!db) return;
    const email = $('email').value.trim(); if (!email) { $('authError').textContent = 'Enter your email address first.'; return; }
    const result = await db.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}${location.pathname}` });
    $('authError').textContent = result.error ? result.error.message : 'Password reset email sent.';
  }
  async function submitAuth(event) {
    event.preventDefault(); if (!db) { $('authError').textContent = 'Supabase is not configured.'; return; }
    const email = $('email').value.trim(); const password = $('password').value; let result;
    if (state.authMode === 'signup') result = await db.auth.signUp({ email, password, options: { emailRedirectTo: `${location.origin}${location.pathname}`, data: { display_name: $('displayName').value.trim() || email.split('@')[0] } } });
    else if (state.authMode === 'reset') result = await db.auth.updateUser({ password });
    else result = await db.auth.signInWithPassword({ email, password });
    if (result.error) { $('authError').textContent = result.error.message; return; }
    $('authDialog').close();
    if (result.data.session) { state.session = result.data.session; state.user = result.data.session.user; $('account').textContent = `Signed in · ${state.user.email || 'Account'}`; notify('Signed in. Loading your family archives…', 'success'); await loadTrees(); }
    if (state.authMode === 'signup' && !result.data.session) notify('Account created. Check your email to verify it before signing in.', 'success');
  }

  async function loadTrees(openId = null) {
    if (archiveLoad && !openId) return archiveLoad;
    const pending = loadTreesInternal(openId); archiveLoad = pending;
    try { return await pending; } finally { if (archiveLoad === pending) archiveLoad = null; }
  }
  async function loadTreesInternal(openId = null) {
    if (!state.user) return;
    $('tree').replaceChildren(Object.assign(document.createElement('div'), {className:'empty',textContent:'Signed in. Loading your family archive…'}));
    $('account').textContent = `Signed in · ${state.user.email || 'Account'}`;
    try {
      const generation = authGeneration; const trees = await fetchPaged(() => db.from('family_trees').select('id,name,owner_id,created_at,deleted_at').is('deleted_at', null).order('created_at').order('id')); if (generation !== authGeneration || !state.user) return; state.trees = trees;
    } catch (error) {
      requireSchema(error);
      return;
    }
    state.schemaReady = true;
    if (!state.trees.length) { state.tree = null; state.role = null; $('account').textContent = `Signed in · ${state.user.email || 'Account'}`; notify('Signed in. Create your first family tree to begin.', 'success'); render(); renderArchives(); return; }
    try { await loadTree(openId || state.tree?.id || state.trees[0].id); } catch(error) { requireSchema(error); const message=document.createElement('div'); message.className='empty'; message.textContent='Unable to load archive: '+(error.message||String(error)); message.append(makeButton('Retry',()=>loadTrees())); $('tree').replaceChildren(message); }
  }

  async function loadTree(treeId) {
    const generation = ++treeGeneration; const userId = state.user?.id; if (!userId) return; if (state.channel) { const channel = state.channel; state.channel = null; db.removeChannel(channel).catch(console.warn); }
    state.role = null; state.people = []; state.links = []; if (state.tree?.id !== treeId) state.selected = null; $('addPerson').disabled = true;
    state.tree = state.trees.find(tree => tree.id === treeId) || state.trees[0];
    if (!state.tree) { renderArchives(); return; }
    const membership = await db.from('tree_members').select('role').eq('tree_id', state.tree.id).eq('user_id', state.user.id).single(); if (generation !== treeGeneration || state.user?.id !== userId) return; if (membership.error) { requireSchema(membership.error); return; } state.role = membership.data.role; $('addPerson').disabled = !editable(); $('account').textContent = `Signed in · ${state.user.email || 'Account'}`;
    const queries = await Promise.all([
      Promise.resolve(membership),
      fetchPaged(() => db.from('people').select('*').eq('tree_id', state.tree.id).is('deleted_at', null).order('created_at').order('id')),
      fetchPaged(() => db.from('relationships').select('*').eq('tree_id', state.tree.id).is('deleted_at', null).order('created_at').order('id')),
      fetchPaged(() => db.from('tree_members').select('user_id,role,joined_at').eq('tree_id', state.tree.id).order('joined_at').order('user_id')).catch(error=>{console.warn(error);return [];}),
      fetchPaged(() => db.from('family_events').select('*').eq('tree_id', state.tree.id).is('deleted_at', null).order('event_date').order('id')).catch(error=>{console.warn(error);return [];}),
      fetchPaged(() => db.from('media_assets').select('*').eq('tree_id', state.tree.id).is('deleted_at', null).order('created_at', { ascending: false }).order('id')).catch(error=>{console.warn(error);return [];}),
      fetchPaged(() => db.from('media_tags').select('media_id,person_id,created_by').order('media_id').order('person_id')).catch(error => { console.warn(error); return []; })
    ]);
    if (generation !== treeGeneration || state.user?.id !== userId) return;
    const failure = queries.find(result => result?.error);
    if (failure) { requireSchema(failure.error); return; }
    state.role = queries[0].data.role; state.people = queries[1] || []; state.links = queries[2] || []; state.members = queries[3] || []; state.events = queries[4] || []; state.media = queries[5] || []; const mediaIds = new Set(state.media.map(item => item.id)); state.tags = (queries[6] || []).filter(tag => mediaIds.has(tag.media_id));
    state.graph = relationEngine?.buildGraph(state.people, state.links); render();
    if (state.members.length) { const profiles = await db.from('profiles').select('id,display_name').in('id', state.members.map(member => member.user_id)); if (!profiles.error) { const names = new Map(profiles.data.map(profile => [profile.id, profile])); state.members.forEach(member => { member.profiles = names.get(member.user_id); }); } }
    await hydrateMediaUrls();
    if (generation !== treeGeneration || state.user?.id !== userId) return;
    $('search').disabled = false; $('addPerson').disabled = !editable(); $('membersNav').classList.toggle('hidden', !admin()); $('connectionsNav')?.classList.toggle('hidden', !admin()); $('account').textContent = `Signed in · ${state.user.email || 'Account'}`;
    notify(`${state.tree.name} · ${state.role}`, 'success'); render(); try { subscribe(); } catch (error) { console.warn(error); }
  }

  async function hydrateMediaUrls() {
    await Promise.all([...state.people, ...state.media].map(async item => {
      const path = item.photo_path || item.storage_path; if (!path) return;
      const result = await db.storage.from('family-photos').createSignedUrl(path, 3600);
      if (!result.error) { item.photo_url = result.data.signedUrl; item._photoExpiresAt = Date.now() + 3600000; }
    }));
  }
  async function refreshRealtime(table, payload) {
    const record = payload.new || payload.old || {};
    if (record.tree_id && record.tree_id !== state.tree?.id) return;
    const id = record.id;
    if (!id) return;
    const target = table === 'people' ? 'people' : table === 'relationships' ? 'relationships' : table === 'family_events' ? 'events' : 'media';
    const list = state[target];
    if (payload.eventType === 'DELETE') {
      state[target] = list.filter(item => item.id !== id);
    } else {
      const result = await db.from(table).select('*').eq('id', id).maybeSingle();
      if (result.error) return showError(result.error);
      if (!result.data) state[target] = list.filter(item => item.id !== id);
      else state[target] = [...list.filter(item => item.id !== id), result.data];
      if (table === 'media_assets' && result.data) await hydrateMediaUrls();
    }
    state.graph = relationEngine?.buildGraph(state.people, state.links);
    render();
  }
  function subscribe() {
    state.channel = db.channel(`advanced-family-tree-${state.tree.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'people', filter: `tree_id=eq.${state.tree.id}` }, payload => refreshRealtime('people', payload).catch(showError))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'relationships', filter: `tree_id=eq.${state.tree.id}` }, payload => refreshRealtime('relationships', payload).catch(showError))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'family_events', filter: `tree_id=eq.${state.tree.id}` }, payload => refreshRealtime('family_events', payload).catch(showError))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'media_assets', filter: `tree_id=eq.${state.tree.id}` }, payload => refreshRealtime('media_assets', payload).catch(showError))
      .subscribe();
  }

  function endpointLinks() { return state.links.filter(link => !link.deleted_at && PARENT_TYPES.has(link.relationship_type)); }
  function neighbours(id, direction = 'both') {
    if (!state.graph || !relationEngine) return [];
    return relationEngine.neighbours(state.graph, id, { direction: direction === 'both' ? undefined : direction, includeMarriage: true });
  }
  function visibleIds() {
    const people = activePeople(); if (state.mode === 'all' || !state.selected) return new Set(people.map(person => person.id));
    const result = new Set([state.selected]); const directions = state.mode === 'both' ? ['up', 'down'] : [state.mode === 'ancestors' ? 'up' : 'down']; const queue = [{ id: state.selected, depth: 0 }];
    for (let cursor=0; cursor<queue.length; cursor++) { const current = queue[cursor]; if (state.collapsed.has(current.id) && current.depth > 0) continue; neighbours(current.id).forEach(edge => { if (edge.direction === 'side' || directions.includes(edge.direction)) { if (!result.has(edge.id)) { result.add(edge.id); queue.push({ id: edge.id, depth: current.depth + 1 }); } } }); }
    return result;
  }
  function validatedPreviewLinks(ids) {
    const seen=new Set(), accepted=[], children=new Map();
    const reaches=(start,target)=>{const queue=[start],visited=new Set(queue);for(let i=0;i<queue.length;i++){if(queue[i]===target)return true;for(const next of children.get(queue[i])||[])if(!visited.has(next)){visited.add(next);queue.push(next);}}return false;};
    for(const l of state.links){if(l.deleted_at||!ids.has(l.parent_id)||!ids.has(l.child_id)||l.parent_id===l.child_id)continue;const symmetric=SYMMETRIC_TYPES.has(l.relationship_type);if(!symmetric&&!PARENT_TYPES.has(l.relationship_type))continue;const pair=symmetric?[l.parent_id,l.child_id].sort():[l.parent_id,l.child_id];const key=[l.relationship_type,...pair].join(':');if(seen.has(key))continue;if(!symmetric){if(reaches(l.child_id,l.parent_id))continue;if(!children.has(l.parent_id))children.set(l.parent_id,[]);children.get(l.parent_id).push(l.child_id);}seen.add(key);accepted.push(l);}
    return accepted;
  }
  function getLevels(ids, links=validatedPreviewLinks(ids)) {
    const groups=new Map([...ids].map(id=>[id,id]));
    const root=id=>{while(groups.get(id)!==id)id=groups.get(id);return id;};
    const parents=links.filter(l=>PARENT_TYPES.has(l.relationship_type));
    const graph=()=>{const edges=new Map([...ids].map(id=>[root(id),new Set()]));for(const l of parents){const a=root(l.parent_id),b=root(l.child_id);edges.get(a).add(b);}return edges;};
    const acyclic=edges=>{const degrees=new Map([...edges.keys()].map(id=>[id,0]));for(const next of edges.values())for(const id of next)degrees.set(id,degrees.get(id)+1);const queue=[...degrees.keys()].filter(id=>degrees.get(id)===0);for(let i=0;i<queue.length;i++)for(const id of edges.get(queue[i])){degrees.set(id,degrees.get(id)-1);if(degrees.get(id)===0)queue.push(id);}return queue.length===degrees.size;};
    for(const l of links.filter(l=>l.relationship_type==='spouse')){const a=root(l.parent_id),b=root(l.child_id);if(a===b)continue;groups.set(b,a);if(!acyclic(graph()))groups.set(b,b);}
    const edges=graph(),degrees=new Map([...edges.keys()].map(id=>[id,0])),levels=new Map([...edges.keys()].map(id=>[id,0]));for(const next of edges.values())for(const id of next)degrees.set(id,degrees.get(id)+1);const queue=[...degrees.keys()].filter(id=>degrees.get(id)===0);for(let i=0;i<queue.length;i++){const a=queue[i];for(const b of edges.get(a)){levels.set(b,Math.max(levels.get(b),levels.get(a)+1));degrees.set(b,degrees.get(b)-1);if(degrees.get(b)===0)queue.push(b);}}
    return Object.fromEntries([...ids].map(id=>[id,levels.get(root(id))||0]));
  }
  function orderFamilyRows(rows, levels) {
    const ids=new Set(Object.values(rows).flat().map(p=>p.id)),links=validatedPreviewLinks(ids);
    const parents=new Map(),partners=new Map(),children=new Map();
    const add=(map,a,b)=>{if(!map.has(a))map.set(a,[]);map.get(a).push(b);};
    for(const l of links){if(PARENT_TYPES.has(l.relationship_type)){add(parents,l.child_id,l.parent_id);add(children,l.parent_id,l.child_id);}else if(l.relationship_type==='spouse'){add(partners,l.parent_id,l.child_id);add(partners,l.child_id,l.parent_id);}}
    const ranks=new Map();
    for(const level of Object.keys(rows).map(Number).sort((a,b)=>a-b)){
      const row=rows[level],byId=new Map(row.map(p=>[p.id,p]));
      const score=p=>{const values=(parents.get(p.id)||[]).filter(id=>ranks.has(id)).map(id=>ranks.get(id));return values.length?values.reduce((a,b)=>a+b,0)/values.length:Infinity;};
      row.sort((a,b)=>(score(a)-score(b))||a.name.localeCompare(b.name));
      const seen=new Set(),blocks=[];
      for(const p of row){if(seen.has(p.id))continue;const block=[p];seen.add(p.id);for(let i=0;i<block.length;i++)for(const id of partners.get(block[i].id)||[])if(byId.has(id)&&!seen.has(id)){seen.add(id);block.push(byId.get(id));}block.sort((a,b)=>(score(a)-score(b))||a.name.localeCompare(b.name));blocks.push(block);}
      const cost=order=>{const pos=new Map(order.map((p,i)=>[p.id,i]));let total=0;for(const p of order){const target=score(p);if(Number.isFinite(target))total+=Math.abs(pos.get(p.id)-(order.length-1)/2-target);for(const id of partners.get(p.id)||[])if(pos.has(id))total+=2*Math.max(0,Math.abs(pos.get(p.id)-pos.get(id))-1);}return total;};
      let ordered=blocks.flat();for(let pass=0;pass<4;pass++){let improved=false;for(let i=0;i<blocks.length-1;i++){const trial=blocks.slice();[trial[i],trial[i+1]]=[trial[i+1],trial[i]];const next=trial.flat();if(cost(next)<cost(ordered)){[blocks[i],blocks[i+1]]=[blocks[i+1],blocks[i]];ordered=next;improved=true;}}if(!improved)break;}
      rows[level]=ordered;ordered.forEach((p,i)=>ranks.set(p.id,i-(ordered.length-1)/2));
    }
  }
  function render() {
    const tree = $('tree'); if (!tree) return; tree.replaceChildren();
    const people = activePeople(); people.forEach(person => { delete person._x; delete person._y; }); if (!state.tree) { const empty = Object.assign(document.createElement('div'), { className: 'empty', textContent: 'Create or join a family archive to begin.' }); if (state.user) empty.append(document.createElement('br'), makeButton('Create or join family tree', renderArchives)); tree.append(empty); return; }
    if (!people.length) { tree.style.width='100%'; tree.style.height='580px'; const empty=Object.assign(document.createElement('div'),{className:'empty'}); empty.append(document.createTextNode(editable()?'Start with yourself, then add your relatives directly on the tree.':'No family members have been added yet.')); if(editable()) empty.append(document.createElement('br'),makeButton('+ Add yourself',()=>openPerson())); tree.append(empty); return; }
    if (!people.some(p=>p.id===state.selected)) state.selected=people[0].id;
    const ids = visibleIds(); const previewLinks=validatedPreviewLinks(ids); const levels = getLevels(ids,previewLinks); const rows = {}; const positions = {};
    people.filter(person => ids.has(person.id)).forEach(person => { const level = levels[person.id] || 0; (rows[level] ||= []).push(person); });
    orderFamilyRows(rows, levels);
    const width = Math.max(700, ...Object.values(rows).map(row => row.length * 165 + 60)); const height = Math.max(580, (Math.max(0, ...Object.keys(rows).map(Number)) + 1) * 180 + 60); tree.style.width = `${width}px`; tree.style.height = `${height}px`;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('width', width); svg.setAttribute('height', height); svg.style.position = 'absolute'; tree.append(svg);
    Object.entries(rows).forEach(([level, row]) => row.forEach((person, index) => { const x = (width - row.length * 165) / 2 + index * 165 + 15; const y = 35 + Number(level) * 180; person._x = x; person._y = y; positions[person.id] = [x, y]; const card = document.createElement('div'); card.className = `person${state.selected === person.id ? ' active' : ''}${state.highlightIds.has(person.id) ? ' path-highlight' : ''}`; card.style.contentVisibility = 'auto'; card.style.containIntrinsicSize = '145px 124px'; card.style.left = `${x}px`; card.style.top = `${y}px`; card.title = person.dhivehi_name || person.name; card.setAttribute('role', 'button'); card.tabIndex = 0; card.setAttribute('aria-label', `Open profile for ${person.name}`); const image = person.photo_url ? Object.assign(document.createElement('img'), { src: person.photo_url, alt: person.name }) : Object.assign(document.createElement('div'), { textContent: safe(person.name).slice(0, 1).toUpperCase() }); image.className = 'avatar'; if (image.tagName === 'IMG') { image.loading = 'lazy'; image.decoding = 'async'; } image.setAttribute('aria-hidden', 'true'); card.append(image, Object.assign(document.createElement('b'), { textContent: person.name }), Object.assign(document.createElement('small'), { textContent: (person.id===state.selected?'Selected profile':relationDescription(state.selected,person.id,null).replace('Connected through marriage or in-law relationships','In-law').replace('Connected through marriage or in-laws','In-law')) })); const select = () => { state.selected = person.id; render(); }; card.onclick = select; card.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(); } }; tree.append(card); }));
    const ns = 'http://www.w3.org/2000/svg';
    const links = previewLinks.filter(link => positions[link.parent_id] && positions[link.child_id]);
    const marriages = new Map();
    const pairKey = (a,b) => [a,b].sort().join(':');
    const draw = (d, color, dashed, label, highlighted) => {
      const path = document.createElementNS(ns,'path');
      path.setAttribute('d',d); path.setAttribute('stroke',highlighted?'#ffd27e':color);
      path.setAttribute('fill','none'); path.setAttribute('stroke-width',highlighted?'4':'2');
      if(dashed) path.setAttribute('stroke-dasharray','6 4');
      const title = document.createElementNS(ns,'title'); title.textContent=label; path.append(title);
      svg.append(path);
    };
    for(const link of links) {
      if(!SYMMETRIC_TYPES.has(link.relationship_type)) continue;
      const a=positions[link.parent_id], b=positions[link.child_id];
      const left=a[0]<=b[0]?a:b, right=left===a?b:a;
      const adjacent=a[1]===b[1] && right[0]-left[0]<=170;
      const y=left[1]+62;
      const d=adjacent ? `M${left[0]+145} ${y} H${right[0]}` : `M${a[0]+72} ${a[1]} V${Math.min(a[1],b[1])-12} H${b[0]+72} V${b[1]}`;
      draw(d,'#c49d72',link.relationship_type==='former_spouse',TYPE_LABELS[link.relationship_type],state.highlightLinks.has(link.id));
      if(adjacent && link.relationship_type==='spouse') marriages.set(pairKey(link.parent_id,link.child_id),[(left[0]+145+right[0])/2,y]);
    }
    const byChild=new Map();
    for(const link of links) {
      if(!PARENT_TYPES.has(link.relationship_type)) continue;
      if(!byChild.has(link.child_id)) byChild.set(link.child_id,[]);
      byChild.get(link.child_id).push(link);
    }
    for(const [childId, group] of byChild) {
      const b=positions[childId], used=new Set();
      const biological=group.filter(link=>link.relationship_type==='parent');
      if(biological.length===2) {
        const [one,two]=biological, joint=marriages.get(pairKey(one.parent_id,two.parent_id));
        if(joint && b[1]>joint[1]+62) {
          const mid=(joint[1]+62+b[1])/2;
          draw(`M${joint[0]} ${joint[1]} V${mid} H${b[0]+72} V${b[1]}`,'#4b9c91',false,'Shared biological parents',state.highlightLinks.has(one.id)||state.highlightLinks.has(two.id));
          used.add(one.id); used.add(two.id);
        }
      }
      for(const link of group) {
        if(used.has(link.id)) continue;
        const a=positions[link.parent_id], mid=a[1]+124+12+((Math.round(a[0]/165)%5)*8);
        draw(`M${a[0]+72} ${a[1]+124} V${mid} H${b[0]+72} V${b[1]}`,'#4b9c91',link.relationship_type!=='parent',TYPE_LABELS[link.relationship_type]||link.relationship_type,state.highlightLinks.has(link.id));
      }
    }
    svg.setAttribute('aria-hidden', 'true');
    try {
    if (positions[state.selected]) {
      const focus=people.find(p=>p.id===state.selected);
      const parentsOf=id=>state.links.filter(l=>!l.deleted_at&&PARENT_TYPES.has(l.relationship_type)&&l.child_id===id).map(l=>people.find(p=>p.id===l.parent_id)).filter(Boolean);
      const spousesOf=id=>state.links.filter(l=>!l.deleted_at&&l.relationship_type==='spouse'&&(l.parent_id===id||l.child_id===id)).map(l=>people.find(p=>p.id===(l.parent_id===id?l.child_id:l.parent_id))).filter(Boolean);
      const parents=parentsOf(focus.id), biological=parents.filter(p=>state.links.some(l=>!l.deleted_at&&l.parent_id===p.id&&l.child_id===focus.id&&l.relationship_type==='parent')),father=biological.find(p=>p.gender==='male'),mother=biological.find(p=>p.gender==='female')||biological.find(p=>!p.gender&&father&&spousesOf(father.id).some(q=>q.id===p.id));
      const panel=document.createElement('section');panel.style.cssText='position:absolute;left:12px;top:8px;right:12px;padding:12px;background:#10262e;border:1px solid #36565d;border-radius:12px;';
      panel.append(Object.assign(document.createElement('h3'),{textContent:'Build your family tree'}));
      const grid=document.createElement('div');grid.style.cssText='display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;text-align:center;';
      const slot=(label,p,target,kind,span=1)=>{const cell=document.createElement('div');cell.style.cssText='grid-column:span '+span+';display:grid;gap:4px;';const btn=makeButton(p?p.name:'+ Add '+label,()=>{if(p){state.selected=p.id;render();}else if(target&&editable()){state.selected=target.id;openPerson(null,kind);}});btn.disabled=!p&&(!target||!editable());btn.style.cssText='min-height:52px;white-space:normal;border:1px '+(p?'solid':'dashed')+' #59958f;';cell.append(btn,Object.assign(document.createElement('small'),{textContent:label}));grid.append(cell);};
      const row=(label,items,actions=[])=>{const box=document.createElement('div');box.style.cssText='grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:center;padding:8px;';box.append(Object.assign(document.createElement('b'),{textContent:label}));for(const p of items)box.append(makeButton(p.name,()=>{state.selected=p.id;render();}));if(editable())for(const [label,kind] of actions)box.append(makeButton(label,()=>openPerson(null,kind)));grid.append(box);return box;};
      slot('Father',father,focus,'father',2);slot('Mother',mother,focus,'mother',2);
      const candidates=[...new Map([...(father?spousesOf(father.id):[]),...(mother?spousesOf(mother.id):[])].filter(p=>!parents.some(q=>q.id===p.id)).map(p=>[p.id,p])).values()];
      if(editable())for(const p of candidates){const box=row('Suggested parent',[p]);box.append(makeButton('Confirm relationship',async()=>{const type=prompt('Is '+p.name+' a biological parent or stepparent? Type parent or step.','parent');if(!type||!['parent','step'].includes(type.trim().toLowerCase()))return;try{await insertLink({parent_id:p.id,child_id:focus.id,relationship_type:type.trim().toLowerCase()==='parent'?'parent':'stepparent'});await loadTree(state.tree.id);}catch(e){alert(e.message);}}));}
      const center=document.createElement('div');center.style.cssText='grid-column:1/-1;background:#20554f;padding:14px;border-radius:8px;font-weight:bold;';center.textContent=focus.name;grid.append(center);
      const spouses=spousesOf(focus.id);row('Spouse',spouses,spouses.length?[]:[['+ Add spouse','spouse']]);
      row('Siblings',people.filter(p=>p.id!==focus.id&&parentsOf(p.id).some(q=>parents.some(parent=>parent.id===q.id))),[['+ Brother','brother'],['+ Sister','sister']]);
      row('Children',people.filter(p=>parentsOf(p.id).some(q=>q.id===focus.id)),[['+ Son','son'],['+ Daughter','daughter']]);
      const other=parents.filter(p=>p.id!==father?.id&&p.id!==mother?.id);if(other.length)row('Other parents',other);
      panel.append(grid);tree.append(panel);const shift=panel.offsetHeight+25;svg.style.top=shift+'px';tree.querySelectorAll('.person').forEach(card=>card.style.top=(parseFloat(card.style.top)+shift)+'px');people.forEach(p=>{if(p._y!=null)p._y+=shift;});tree.style.height=(height+shift)+'px';
    }
    } catch(error) { console.error('Family builder:',error); notify('Family builder could not load: '+error.message,'error'); }
    detail(); applyZoom(); renderMiniMap();
  }
  function detail() {
    const panel = $('detail'); panel.replaceChildren(); const person = state.people.find(item => item.id === state.selected && !item.deleted_at);
    if (!person) { panel.append(Object.assign(document.createElement('h2'), { textContent: 'Family profile' }), Object.assign(document.createElement('p'), { textContent: 'Select a person to explore their relationships.' })); return; }
    const head = document.createElement('div'); head.className = 'profilehead'; const info = document.createElement('div'); info.append(Object.assign(document.createElement('h2'), { textContent: person.name }), Object.assign(document.createElement('small'), { textContent: `${person.birth || ''}${person.death ? ` – ${person.death}` : ''}` })); head.append(person.photo_url ? Object.assign(document.createElement('img'), { src: person.photo_url, alt: person.name, className: 'avatar' }) : Object.assign(document.createElement('div'), { textContent: safe(person.name).slice(0,1).toUpperCase(), className: 'avatar' }), info); panel.append(head);
    const tabs = document.createElement('div'); tabs.className = 'tabs'; ['Overview','Family','Media','Timeline'].forEach(label => { const button = makeButton(label, () => label === 'Overview' ? detail() : label === 'Family' ? showFamilyPanel(person) : label === 'Media' ? showMediaPanel(person) : showTimeline(person)); tabs.append(button); }); panel.append(tabs);
    [['Birth',person.birth],['Death',person.death],['Dhivehi name',person.dhivehi_name],['Alternative names',person.alternative_names],['Nickname',person.nickname],['Gender',person.gender],['Living status',person.living_status],['Birthplace',person.birth_place],['Nationality',person.nationality],['Atoll',person.atoll],['Island',person.current_island || person.island],['House name',person.current_house_name || person.house],['Occupation',person.occupation],['Education',person.education],['Biography',person.bio],['Notes',person.notes]].forEach(([key, value]) => { if (!value) return; const row = document.createElement('div'); row.className = 'detailrow'; row.append(Object.assign(document.createElement('b'), { textContent: key }), Object.assign(document.createElement('span'), { textContent: value })); panel.append(row); });
    const connections = document.createElement('div'); connections.append(Object.assign(document.createElement('h3'), { textContent: 'Family connections' })); neighbours(person.id).forEach(edge => { const other = state.people.find(item => item.id === edge.id && !item.deleted_at); if (!other) return; connections.append(makeButton(`${TYPE_LABELS[edge.link.relationship_type] || edge.link.relationship_type}: ${other.name}`, () => { state.selected = other.id; render(); })); }); panel.append(connections);
    const quick = document.createElement('div'); quick.className = 'tool-row'; ['father','mother','brother','sister','spouse','son','daughter','adoptive_parent','adopted_child','stepparent','guardian'].forEach(kind => quick.append(makeButton(kind.replace('_',' '), () => openPerson(null, kind)))); panel.append(quick);
    if (editable()) { panel.append(makeButton('Edit profile', () => openPerson(person)), makeButton('+ Add relative', () => openPerson()), makeButton('Link existing person', openLinkDialog), makeButton('Add event', () => openEvent(person)), makeButton('Add memory', () => openMedia(person)), makeButton('How am I related?', () => openCalculator(person)), makeButton(state.collapsed.has(person.id) ? 'Expand branch' : 'Collapse branch', () => toggleBranch(person.id)), makeButton('Move to recycle bin', () => softDelete(person), 'danger')); }
    if (person.claimed_by === state.user?.id) panel.append(Object.assign(document.createElement('p'), { className: 'success', textContent: 'This is your claimed profile.' }), makeButton('Show my relationships', () => showMyRelationships(person)));
    else if (!person.claimed_by) panel.append(makeButton('This is me', () => claimProfile(person)));
  }
  function showMyRelationships(person) { const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: `Your place in ${state.tree.name}` }), makeButton('Return to my profile', () => { state.selected = person.id; render(); })); activePeople().filter(item => item.id !== person.id).map(item => ({ item, relation: relationEngine?.relationship(state.graph, state.people, person.id, item.id) })).filter(entry => entry.relation && entry.relation.kind !== 'unknown').slice(0, 80).forEach(entry => panel.append(makeButton(`${entry.item.name} · ${window.familyTranslate?.(entry.relation.label) || entry.relation.label}`, () => { state.selected = entry.item.id; render(); }))); if (panel.children.length === 1) panel.append(Object.assign(document.createElement('p'), { textContent: 'No recorded relationships yet.' })); }
  function showFamilyPanel(person) { const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: `${person.name}'s family` })); const related = neighbours(person.id); if (!related.length) panel.append(Object.assign(document.createElement('p'), { textContent: 'No relationships recorded yet.' })); related.forEach(edge => { const other = state.people.find(item => item.id === edge.id); if (other) panel.append(makeButton(`${TYPE_LABELS[edge.link.relationship_type] || edge.link.relationship_type}: ${other.name}`, () => { state.selected = other.id; render(); })); }); }
  function showMediaPanel(person) { const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: `${person.name}'s memories` }), makeButton('+ Upload memories', () => openMedia(person))); const media = state.media.filter(item => !item.deleted_at && item.photo_url); const grid = document.createElement('div'); grid.className = 'gallery-grid'; media.forEach(item => { const button = document.createElement('button'); const image = Object.assign(document.createElement('img'), { src: item.photo_url, alt: item.caption || item.title || 'Family memory', className: 'avatar' }); button.append(image, Object.assign(document.createElement('span'), { textContent: item.caption || item.title || 'Memory' })); button.onclick = () => window.open(item.photo_url, '_blank', 'noopener'); grid.append(button); }); panel.append(grid); if (!grid.children.length) panel.append(Object.assign(document.createElement('p'), { textContent: 'No uploaded memories yet.' })); }
  function showTimeline(person) { const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: `${person.name}'s timeline` }), makeButton('+ Add event', () => openEvent(person))); state.events.filter(event => !event.deleted_at && event.person_id === person.id).forEach(event => { const item = document.createElement('div'); item.className = 'timeline-item'; item.append(Object.assign(document.createElement('b'), { textContent: `${event.event_date || 'Undated'} · ${event.title}` }), Object.assign(document.createElement('p'), { textContent: `${event.description || ''}${event.location ? ` · ${event.location}` : ''}` })); panel.append(item); }); }

  function openPerson(person = null, quickKind = '') {
    if (!editable()) return notify('Only authorized editors can change this family tree.', 'error'); state.editing = person?.id || null;
    $('personTitle').textContent = person ? 'Edit profile' : quickKind ? `Add ${quickKind.replaceAll('_',' ')}` : 'Add family member';
    ['fullName','birth','death','house','bio','island'].forEach(id => $(id).value = (id === 'fullName' ? person?.name : person?.[id]) || '');
    const fields = { dhivehiName:'dhivehi_name', alternativeNames:'alternative_names', nickname:'nickname', gender:'gender', birthPrecision:'birth_precision', birthPlace:'birth_place', nationality:'nationality', atoll:'atoll', currentIsland:'current_island', currentHouseName:'current_house_name', historicalHouseNames:'historical_house_names', occupation:'occupation', education:'education', notes:'notes', livingStatus:'living_status', privacyLevel:'privacy_level' };
    Object.entries(fields).forEach(([input, key]) => { if ($(input)) $(input).value = person?.[key] || $(input).options?.[0]?.value || ''; });
    $('photo').value = ''; $('relation').value = QUICK_RELATIONS[quickKind]?.type || ''; $('relation').disabled = Boolean(person) || !state.selected; $('relationLabel').classList.toggle('hidden', Boolean(person) || Boolean(quickKind)); $('personError').textContent = '';
    if (QUICK_RELATIONS[quickKind]?.gender) $('gender').value = QUICK_RELATIONS[quickKind].gender;
    $('personDialog').showModal();
  }
  function personValues() {
    const fields = { name:'fullName', birth:'birth', death:'death', house:'house', bio:'bio', island:'island', dhivehi_name:'dhivehiName', alternative_names:'alternativeNames', nickname:'nickname', gender:'gender', birth_precision:'birthPrecision', birth_place:'birthPlace', nationality:'nationality', atoll:'atoll', current_island:'currentIsland', current_house_name:'currentHouseName', historical_house_names:'historicalHouseNames', occupation:'occupation', education:'education', notes:'notes', living_status:'livingStatus', privacy_level:'privacyLevel' };
    return Object.fromEntries(Object.entries(fields).map(([key, id]) => [key, $(id)?.value.trim?.() || $(id)?.value || '']));
  }
  function duplicateCandidates(values, ignoreId = null) { const normalized = values.name.toLocaleLowerCase().replace(/\s+/g, ' ').trim(); return activePeople().filter(person => person.id !== ignoreId && person.name.toLocaleLowerCase().replace(/\s+/g, ' ').trim() === normalized && (!values.birth || !person.birth || values.birth === person.birth)); }
  let personSaving = false;
  async function savePerson(event) {
    event.preventDefault(); if (personSaving) return; personSaving = true; const submit = $('personForm').querySelector('button.primary'); if (submit) submit.disabled = true; try { await savePersonInternal(event); } finally { personSaving = false; if (submit) submit.disabled = false; }
  }
  async function savePersonInternal(event) {
    event.preventDefault(); if (!state.tree || !editable()) return; const values = personValues(); if (!values.name) { text('personError', 'Full name is required.'); return; }
    const existing = duplicateCandidates(values, state.editing); if (existing.length && !confirm(`Possible duplicate: ${existing.map(person => person.name).join(', ')}. Create/update anyway?`)) return;
    const chosenFile = $('photo').files[0]; if (chosenFile && (chosenFile.size > 3000000 || !['image/jpeg','image/png','image/webp'].includes(chosenFile.type))) { text('personError','Use a JPG, PNG, or WebP image smaller than 3 MB.'); return; }
    let result; const current = state.people.find(person => person.id === state.editing); if (state.editing && !current) { text('personError','Reload this profile before retrying.'); return; }
    if (current) {
      result = await db.from('people').update(values).eq('id', current.id).eq('tree_id', state.tree.id).eq('updated_at', current.updated_at).select().maybeSingle();
      if (!result.error && !result.data) { text('personError', 'This profile changed in another browser. Reload it before saving your edits.'); return; }
    }
    else result = await db.from('people').insert({ ...values, tree_id: state.tree.id, created_by: state.user.id }).select().single();
    if (result.error) { text('personError', result.error.message); return; }
    const person = result.data; state.editing = person.id; state.people = [...state.people.filter(item => item.id !== person.id), person]; const file = $('photo').files[0];
    if (file) { if (file.size > 3_000_000 || !['image/jpeg','image/png','image/webp'].includes(file.type)) { text('personError', 'Use a JPG, PNG, or WebP image smaller than 3 MB.'); return; } const path = `${state.tree.id}/${person.id}/profile/primary-${crypto.randomUUID()}.${file.type.split('/')[1]}`; const upload = await db.storage.from('family-photos').upload(path, file, { upsert: false, contentType: file.type }); if (upload.error) { text('personError', 'Profile saved, but photograph upload failed: ' + upload.error.message); await loadTree(state.tree.id); return; } const photo = await db.from('people').update({ photo_path: path }).eq('id', person.id).select().single(); if (photo.error) { text('personError', photo.error.message); return; } }
    if (!current && state.selected && $('relation').value) { try { await createRelationshipForNewPerson(person.id, $('relation').value, state.selected); } catch(error) { text('personError','Profile saved but relationship failed: '+error.message); return; } }
    $('personDialog').close(); state.selected = person.id; await loadTree(state.tree.id);
  }
  async function createRelationshipForNewPerson(newId, type, selectedId) {
    if (type === 'sibling') { const parents = endpointLinks().filter(link => link.child_id === selectedId && link.relationship_type === 'parent'); if (!parents.length) return notify('Sibling created without shared parents because none are recorded yet.', 'success'); for (const link of parents) await insertLink({ parent_id: link.parent_id, child_id: newId, relationship_type: 'parent' }); return; }
    const relation = SYMMETRIC_TYPES.has(type) ? { parent_id: [selectedId, newId].sort()[0], child_id: [selectedId, newId].sort()[1] } : type === 'child' ? { parent_id: selectedId, child_id: newId } : { parent_id: newId, child_id: selectedId };
    await insertLink({ ...relation, relationship_type: type === 'child' ? 'parent' : type });
  }
  async function insertLink(values) {
    if (values.parent_id === values.child_id) throw Error('A person cannot be related to themselves.');
    const duplicate = state.links.some(link => !link.deleted_at && link.parent_id === values.parent_id && link.child_id === values.child_id && link.relationship_type === values.relationship_type); if (duplicate) return;
    const result = await db.from('relationships').insert({ ...values, tree_id: state.tree.id, created_by: state.user.id }); if (result.error) throw result.error;
  }
  function openLinkDialog() { if (!state.selected) return; const select = $('linkPerson'); select.replaceChildren(); activePeople().filter(person => person.id !== state.selected).forEach(person => select.append(Object.assign(document.createElement('option'), { value: person.id, textContent: person.name }))); $('linkError').textContent = ''; $('linkDialog').showModal(); }
  async function linkExisting(event) { event.preventDefault(); const other = $('linkPerson').value; const kind = $('linkType').value; try { const relation = SYMMETRIC_TYPES.has(kind) ? { parent_id: [state.selected, other].sort()[0], child_id: [state.selected, other].sort()[1], relationship_type: kind } : kind === 'child' ? { parent_id: state.selected, child_id: other, relationship_type: 'parent' } : { parent_id: other, child_id: state.selected, relationship_type: kind }; await insertLink(relation); $('linkDialog').close(); await loadTree(state.tree.id); } catch (error) { text('linkError', error.message); } }
  function toggleBranch(id) { if (state.collapsed.has(id)) state.collapsed.delete(id); else state.collapsed.add(id); render(); }
  function expandSelected() { if (state.selected) { state.collapsed.delete(state.selected); render(); } }
  async function softDelete(person) { if (!confirm(`Move ${person.name} to the recycle bin?`)) return; const result = await db.from('people').update({ deleted_at: new Date().toISOString(), deleted_by: state.user.id }).eq('id', person.id).eq('tree_id', state.tree.id); if (result.error) return showError(result.error); state.selected = null; await loadTree(state.tree.id); }
  async function showRecycleBin() { if (!admin()) return notify('Only tree administrators can restore deleted profiles.', 'error'); const result = await db.from('people').select('*').eq('tree_id', state.tree.id).not('deleted_at', 'is', null).order('deleted_at', { ascending: false }); if (result.error) return showError(result.error); const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'Recycle bin' })); result.data.forEach(person => { const row = document.createElement('div'); row.className = 'detailrow'; row.append(Object.assign(document.createElement('span'), { textContent: `${person.name} · ${person.deleted_at.slice(0,10)}` }), makeButton('Restore', async () => { const restored = await db.from('people').update({ deleted_at: null, deleted_by: null }).eq('id', person.id); if (restored.error) showError(restored.error); else loadTree(state.tree.id); })); panel.append(row); }); if (!result.data.length) panel.append(Object.assign(document.createElement('p'), { textContent: 'Recycle bin is empty.' })); }

  function ancestors(id) { return relationEngine?.ancestors(state.graph, id) || new Map([[id, 0]]); }
  function shortestPath(from, to) { return relationEngine?.shortestPath(state.graph, from, to) || null; }
  function relationDescription(a, b, path) {
    try { return (state.graph && relationEngine?.relationship(state.graph, state.people, a, b)?.label) || (path ? 'Recorded family connection' : 'No recorded relationship'); } catch(error) { console.warn('Relationship label:',error); return 'Family member'; }
  }
  function openCalculator(person = null) { const options = activePeople(); ['calcA','calcB'].forEach((id, index) => { const select = $(id); select.replaceChildren(); options.forEach(item => select.append(Object.assign(document.createElement('option'), { value: item.id, textContent: item.name }))); if (person && index === 0) select.value = person.id; }); if (person && options.length > 1) $('calcB').value = options.find(item => item.id !== person.id)?.id || ''; $('calcResult').dataset.calculated='false'; $('calcResult').textContent = 'Select two people and calculate.'; $('calculatorDialog').showModal(); }
  document.addEventListener('family-language-change',()=>{if($('calculatorDialog')?.open && $('calcA')?.value && $('calcB')?.value && $('calcResult')?.dataset.calculated==='true')calculateRelationship({preventDefault(){}});});
  function calculateRelationship(event) { event.preventDefault(); const a = $('calcA').value, b = $('calcB').value; if (!a || !b || a === b) { $('calcResult').textContent = 'Choose two different people.'; return; } $('calcResult').dataset.calculated='true'; const path = shortestPath(a, b); state.highlightIds = new Set(path?.ids || []); state.highlightLinks = new Set(path?.links.map(link => link.id) || []); const names = new Map(state.people.map(person => [person.id, person.name])); $('calcResult').textContent = `${names.get(a)} → ${names.get(b)}: ${window.familyTranslate?.(relationDescription(a, b, path)) || relationDescription(a, b, path)}${path ? ` · ${window.familyTranslate?.('Path') || 'Path'}: ${path.ids.map(id => names.get(id)).join(' → ')}` : ''}`; render(); }

  async function claimProfile(person) { const result = await db.rpc('request_profile_claim', { p_person_id: person.id, p_note: 'Requested from the family tree profile.' }); if (result.error) return showError(result.error); notify('Claim request sent to the tree administrator.', 'success'); }
  async function showClaims() { if (!admin()) return; const result = await db.from('profile_claims').select('*,people(name),profiles(display_name)').eq('tree_id', state.tree.id).eq('status', 'pending').order('created_at'); if (result.error) return showError(result.error); const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'Profile claims' })); result.data.forEach(claim => { const row = document.createElement('div'); row.className = 'relationship-card'; row.append(Object.assign(document.createElement('p'), { textContent: `${claim.profiles?.display_name || claim.claimant_id.slice(0, 8)} wants to claim ${claim.people?.name || 'a profile'}.` }), makeButton('Approve', () => reviewClaim(claim, 'approved')), makeButton('Reject', () => reviewClaim(claim, 'rejected'))); panel.append(row); }); if (!result.data.length) panel.append(Object.assign(document.createElement('p'), { textContent: 'No pending claims.' })); }
  async function reviewClaim(claim, status) { const update = await db.rpc('review_profile_claim', { p_claim_id: claim.id, p_status: status }); if (update.error) return showError(update.error); await loadTree(state.tree.id); showClaims(); }
  async function findMyProfile() { const claimed = activePeople().find(person => person.claimed_by === state.user?.id); if (claimed) { state.selected = claimed.id; render(); return; } if (state.tree) await showClaims(); else notify('Open a family tree first.', 'error'); }

  function openEvent(person) { $('eventForm').dataset.personId = person.id; $('eventForm').reset(); $('eventError').textContent = ''; $('eventDialog').showModal(); }
  async function saveEvent(event) { event.preventDefault(); const form = $('eventForm'); const result = await db.from('family_events').insert({ tree_id: state.tree.id, person_id: form.dataset.personId, event_type: $('eventType').value, title: $('eventTitle').value.trim(), event_date: $('eventDate').value.trim(), date_precision: $('eventPrecision').value, location: $('eventLocation').value.trim(), description: $('eventDescription').value.trim(), source: $('eventSource').value.trim(), created_by: state.user.id }); if (result.error) { $('eventError').textContent = result.error.message; return; } $('eventDialog').close(); await loadTree(state.tree.id); }
  function openMedia(person) { $('mediaForm').dataset.personId = person.id; $('mediaForm').reset(); $('mediaError').textContent = ''; $('mediaDialog').showModal(); }
  async function saveMedia(event) { event.preventDefault(); const files = [...$('mediaFiles').files]; if (!files.length) { $('mediaError').textContent = 'Choose at least one file.'; return; } for (const file of files) { if (file.size > 10_000_000 || !['image/jpeg','image/png','image/webp','application/pdf','audio/mpeg','audio/wav'].includes(file.type)) { $('mediaError').textContent = `${file.name} is too large or has an unsupported type.`; return; } const mediaId = crypto.randomUUID(); const ext = file.name.split('.').pop().toLowerCase(); const path = `${state.tree.id}/${$('mediaForm').dataset.personId}/${mediaId}.${ext}`; const upload = await db.storage.from('family-photos').upload(path, file, { upsert: false, contentType: file.type }); if (upload.error) { $('mediaError').textContent = upload.error.message; return; } const result = await db.from('media_assets').insert({ id: mediaId, tree_id: state.tree.id, owner_id: state.user.id, storage_path: path, media_type: file.type.startsWith('image/') ? 'photo' : file.type === 'application/pdf' ? 'document' : 'audio', title: file.name, caption: $('mediaCaption').value.trim(), taken_date: $('mediaDate').value.trim(), location: $('mediaLocation').value.trim(), mime_type: file.type, byte_size: file.size, is_primary: state.media.length === 0 }).select().single(); if (result.error) { $('mediaError').textContent = result.error.message; return; } await db.from('media_tags').insert({ media_id: result.data.id, person_id: $('mediaForm').dataset.personId, created_by: state.user.id }); if (result.data.is_primary && file.type.startsWith('image/')) await db.from('people').update({ photo_path: path }).eq('id', $('mediaForm').dataset.personId); } $('mediaDialog').close(); await loadTree(state.tree.id); }

  function showStatistics() { const people = activePeople(); const generations = getLevels(new Set(people.map(person => person.id))); const count = Math.max(0, ...Object.values(generations)); const living = people.filter(person => person.living_status === 'living' || (!person.living_status || person.living_status === 'unknown') && !person.death).length; const deceased = people.filter(person => person.living_status === 'deceased' || person.death).length; const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'Family statistics' })); const grid = document.createElement('div'); grid.className = 'stat-grid'; [['Members',people.length],['Recorded generations',count + 1],['Living / unknown',living],['Deceased',deceased],['Relationships',state.links.filter(link => !link.deleted_at).length],['Events',state.events.length]].forEach(([label,value]) => { const card = document.createElement('div'); card.className = 'stat-card'; card.append(Object.assign(document.createElement('strong'), { textContent: value }), Object.assign(document.createElement('span'), { textContent: label })); grid.append(card); }); panel.append(grid); }
  function showDuplicateReview(first, second) { const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'Review possible duplicate' }), Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Nothing is merged automatically. Compare both records and choose which profile to preserve.' })); [first, second].forEach((person, index) => { const card = document.createElement('div'); card.className = 'relationship-card'; card.append(Object.assign(document.createElement('h3'), { textContent: person.name }), ...[['Birth',person.birth],['Death',person.death],['Dhivehi',person.dhivehi_name],['House',person.current_house_name || person.house],['Island',person.current_island || person.island],['Notes',person.notes || person.bio]].map(([label,value]) => Object.assign(document.createElement('p'), { textContent: `${label}: ${value || 'Not recorded'}` })), makeButton(`Keep ${index === 0 ? 'this profile' : 'this profile'} and merge the other`, () => mergeProfiles(person, index === 0 ? second : first))); panel.append(card); }); }
  async function mergeProfiles(keep, remove) { if (!admin() || !confirm(`Merge ${remove.name} into ${keep.name}? Relationships, events and tags will be transferred. The removed profile will be recoverable.`)) return; const result = await db.rpc('merge_people', { p_keep_id: keep.id, p_remove_id: remove.id, p_fields: {} }); if (result.error) return showError(result.error); notify('Profiles merged. The operation is recorded for administrator rollback.', 'success'); await loadTree(state.tree.id); }
  async function showHealth() { const people = activePeople(); const issues = []; const duplicates = []; const names = new Map(); people.forEach(person => { const key = `${person.name.toLocaleLowerCase()}|${person.birth || ''}`; if (names.has(key)) { issues.push({ level:'warn', text:`Possible duplicate: ${person.name}` }); duplicates.push([names.get(key), person]); } names.set(key, person); if (person.birth && person.death && Number(person.birth) > Number(person.death)) issues.push({ level:'error', text:`Dates conflict for ${person.name}` }); }); endpointLinks().forEach(link => { const parent = state.people.find(person => person.id === link.parent_id); const child = state.people.find(person => person.id === link.child_id); if (parent?.birth && child?.birth && Number(child.birth) < Number(parent.birth)) issues.push({ level:'warn', text:`Child ${child.name} is recorded before parent ${parent.name}` }); }); const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'Tree health check' }), Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Warnings are suggestions for review, not automatic judgments about unusual family circumstances.' })); if (!issues.length) panel.append(Object.assign(document.createElement('p'), { className: 'health-ok', textContent: 'No obvious issues found in the loaded records.' })); issues.forEach(issue => panel.append(Object.assign(document.createElement('div'), { className: `health-item health-${issue.level}`, textContent: issue.text }))); duplicates.forEach(([first, second]) => panel.append(makeButton(`Compare ${first.name} and ${second.name}`, () => showDuplicateReview(first, second)))); if (admin()) panel.append(makeButton('Review claim requests', showClaims), makeButton('Merge history / rollback', showMergeHistory)); }
  async function showMergeHistory() { if (!admin()) return; const result = await db.from('merge_operations').select('id,keep_person_id,removed_person_id,created_at,rolled_back_at').eq('tree_id', state.tree.id).order('created_at', { ascending: false }); if (result.error) return showError(result.error); const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'Merge history' })); result.data.forEach(operation => { const keep = state.people.find(person => person.id === operation.keep_person_id)?.name || operation.keep_person_id.slice(0,8); const removed = state.people.find(person => person.id === operation.removed_person_id)?.name || operation.removed_person_id.slice(0,8); panel.append(Object.assign(document.createElement('p'), { textContent: `${keep} ← ${removed} · ${operation.created_at.slice(0,10)}` }), operation.rolled_back_at ? Object.assign(document.createElement('span'), { className:'muted', textContent:' Rolled back' }) : makeButton('Rollback', async () => { const rollback = await db.rpc('rollback_merge', { p_operation_id: operation.id }); if (rollback.error) showError(rollback.error); else { notify('Merge rolled back.', 'success'); await loadTree(state.tree.id); showMergeHistory(); } })); }); if (!result.data.length) panel.append(Object.assign(document.createElement('p'), { textContent: 'No merge operations recorded.' })); }

  function renderArchives() { if (!state.user) { showAuth(); return; } if (!$('treeDialog')) return; const list = $('treeList'); list.replaceChildren(Object.assign(document.createElement('h3'), { textContent: 'Your archives' })); state.trees.forEach(tree => { const button = makeButton(`${tree.name}${tree.id === state.tree?.id ? ' · open' : ''}`, async () => { $('treeDialog').close(); await loadTree(tree.id); }); button.style.display = 'block'; button.style.width = '100%'; list.append(button); }); if (!$('treeDialog').open) $('treeDialog').showModal(); }
  async function manageTree(event) { event.preventDefault(); const action = event.submitter?.value; text('treeError',''); if (!state.user) return text('treeError','Please sign in first.'); if (action === 'create' && !$('newTreeName').value.trim()) return text('treeError','Enter a name for your family tree.'); if (action === 'join' && !$('inviteCode').value.trim()) return text('treeError','Enter your invitation code.'); if (action === 'create') { const id = crypto.randomUUID(); const result = await db.from('family_trees').insert({ id, name: $('newTreeName').value.trim(), owner_id: state.user.id }); if (result.error) return text('treeError', result.error.message); $('treeDialog').close(); await loadTrees(id); } else if (action === 'join') { const token = $('inviteCode').value.trim(); const result = await db.rpc('join_tree_invitation', { p_token: token }); if (result.error) return text('treeError', result.error.message); $('treeDialog').close(); await loadTrees(result.data); } }
  async function showMembers() {
    if (!admin()) return;
    const panel = $('membersList'); panel.replaceChildren(makeButton('Create expiring invitation', createInvite));
    state.members.filter(member => member.role !== 'owner').forEach(member => {
      const row = document.createElement('div'); row.className = 'member-row';
      const label = member.profiles?.display_name || member.user_id.slice(0, 8);
      const select = document.createElement('select'); ['viewer','contributor','editor','administrator'].forEach(role => select.append(Object.assign(document.createElement('option'), { value: role, textContent: role }))); select.value = member.role;
      const save = makeButton('Save', async () => { const result = await db.from('tree_members').update({ role: select.value }).eq('tree_id', state.tree.id).eq('user_id', member.user_id); if (result.error) text('membersError', result.error.message); else { notify('Member role updated.', 'success'); await loadTree(state.tree.id); showMembers(); } });
      const transfer = makeButton('Transfer ownership', () => transferOwnership(member.user_id), 'danger');
      row.append(Object.assign(document.createElement('span'), { textContent: label }), select, save, transfer); panel.append(row);
    });
    $('membersError').textContent = ''; $('membersDialog').showModal();
  }
  async function transferOwnership(userId) {
    if (!state.tree || state.role !== 'owner' || !confirm('Transfer ownership? You will remain an administrator and the other member will become the owner.')) return;
    const result = await db.rpc('transfer_tree_ownership', { p_tree_id: state.tree.id, p_new_owner_id: userId });
    if (result.error) { text('membersError', result.error.message); return; }
    notify('Ownership transferred securely.', 'success'); $('membersDialog').close(); await loadTrees(state.tree.id);
  }
  async function openConnections() {
    if (!state.tree || !admin()) return notify('Only tree administrators can manage connections.', 'error');
    $('connectionTarget').value = ''; $('connectionMessage').value = ''; $('connectionError').textContent = ''; await renderConnections(); $('connectionsDialog').showModal();
  }
  async function renderConnections() {
    if (!state.tree || !$('connectionsList')) return;
    const result = await db.from('tree_connections').select('id,requester_tree_id,target_tree_id,requester_id,status,message,created_at,reviewed_at').or(`requester_tree_id.eq.${state.tree.id},target_tree_id.eq.${state.tree.id}`).order('created_at', { ascending: false });
    if (result.error) { text('connectionError', result.error.message); return; }
    const list = $('connectionsList'); list.replaceChildren(Object.assign(document.createElement('h3'), { textContent: 'Requests and connections' }));
    (result.data || []).forEach(connection => {
      const row = document.createElement('div'); row.className = 'relationship-card';
      const direction = connection.requester_tree_id === state.tree.id ? 'Outgoing' : 'Incoming';
      row.append(Object.assign(document.createElement('p'), { textContent: `${direction} · ${connection.status} · ${connection.requester_tree_id === state.tree.id ? connection.target_tree_id : connection.requester_tree_id}` }), Object.assign(document.createElement('p'), { className: 'muted', textContent: connection.message || '' }));
      if (connection.status === 'pending' && connection.target_tree_id === state.tree.id) { row.append(makeButton('Accept', () => reviewConnection(connection.id, 'accepted')), makeButton('Reject', () => reviewConnection(connection.id, 'rejected'))); }
      if (connection.status === 'accepted') row.append(makeButton('Revoke', () => reviewConnection(connection.id, 'revoked'), 'danger'));
      list.append(row);
    });
    if (!result.data?.length) list.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'No connections yet.' }));
  }
  async function requestConnection(event) {
    event.preventDefault();
    const result = await db.rpc('request_tree_connection', { p_requester_tree_id: state.tree.id, p_target_tree_id: $('connectionTarget').value.trim(), p_message: $('connectionMessage').value.trim() });
    if (result.error) { text('connectionError', result.error.message); return; }
    $('connectionTarget').value = ''; $('connectionMessage').value = ''; notify('Connection request sent.', 'success'); await renderConnections();
  }
  async function reviewConnection(id, status) {
    const result = await db.rpc('review_tree_connection', { p_connection_id: id, p_status: status });
    if (result.error) { text('connectionError', result.error.message); return; }
    notify(`Connection ${status}.`, 'success'); await renderConnections();
  }
  async function createInvite() { const token = crypto.randomUUID().replace(/-/g,'') + crypto.randomUUID().replace(/-/g,'').slice(0,8); const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)); const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,'0')).join(''); const result = await db.from('tree_invitations').insert({ tree_id: state.tree.id, token_hash: hash, role: 'viewer', created_by: state.user.id }).select().single(); if (result.error) return text('membersError', result.error.message); const output = Object.assign(document.createElement('p'), { className:'copy-token', textContent:`Share this token privately. It expires in 7 days and can be used once: ${token}` }); $('membersList').prepend(output); }

  function backupPayload() { return { version: 3, exported_at: new Date().toISOString(), tree: { name: state.tree?.name }, people: activePeople(), relationships: state.links.filter(link => !link.deleted_at), events: state.events.filter(item => !item.deleted_at), media: state.media.filter(item => !item.deleted_at).map(({ photo_url, ...item }) => item), media_tags: state.tags, privacy: 'visible-to-exporting-user' }; }
  function download(data, filename, type = 'application/octet-stream') { const blob = new Blob([data], { type }); const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  function exportData() { if (!state.tree) return; download(JSON.stringify(backupPayload(), null, 2), `${state.tree.name.replace(/[^a-z0-9]+/gi,'-').toLowerCase()}-backup.json`, 'application/json'); }
  async function exportZip() { if (!state.tree || !backupTools) return; const payload = backupPayload(); payload.media_files = {}; const entries = [{ name: 'backup.json', data: JSON.stringify(payload, null, 2) }]; for (const media of payload.media) { const source = state.media.find(item => item.id === media.id)?.photo_url; if (!source) throw Error('Backup incomplete: a media URL is unavailable. Reload the tree and retry.'); try { const response = await fetch(source); if (!response.ok) throw Error('Media download failed'); const zipName = `media/${media.id}-${backupTools.safeName(media.title || 'memory')}`; payload.media_files[media.id] = zipName; entries.push({ name: zipName, data: new Uint8Array(await response.arrayBuffer()) }); } catch (error) { throw Error('Backup cancelled: could not include media file ' + media.id + '. Retry after reloading the tree.'); } } entries[0].data = JSON.stringify(payload, null, 2); download(backupTools.createZip(entries), `${state.tree.name.replace(/[^a-z0-9]+/gi,'-').toLowerCase()}-backup.zip`, 'application/zip'); }
  function exportGedcom() { if (!state.tree || !backupTools) return; download(backupTools.exportGedcom(activePeople(), state.links), `${state.tree.name.replace(/[^a-z0-9]+/gi,'-').toLowerCase()}.ged`, 'application/x-gedcom'); }
  function exportCsv() { if (!state.tree || !backupTools) return; download(backupTools.csv(activePeople()), `${state.tree.name.replace(/[^a-z0-9]+/gi,'-').toLowerCase()}-people.csv`, 'text/csv;charset=utf-8'); }
  function exportSvg() { const tree = $('tree'); if (!tree || !state.tree || !tree.offsetWidth) return notify('Open a family tree before exporting SVG.', 'error'); const ns = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('xmlns', ns); svg.setAttribute('width', tree.offsetWidth); svg.setAttribute('height', tree.offsetHeight); const add = (tag, attrs, value = '') => { const element = document.createElementNS(ns, tag); Object.entries(attrs).forEach(([key, item]) => element.setAttribute(key, item)); if (value) element.textContent = value; svg.append(element); return element; }; state.links.filter(link => !link.deleted_at).forEach(link => { const a = state.people.find(person => person.id === link.parent_id), b = state.people.find(person => person.id === link.child_id); if (!a || !b || a._x == null || b._x == null) return; add('path', { d: SYMMETRIC_TYPES.has(link.relationship_type) ? `M${a._x+72} ${a._y+62} L${b._x+72} ${b._y+62}` : `M${a._x+72} ${a._y+124} V${(a._y+124+b._y)/2} H${b._x+72} V${b._y}`, stroke: SYMMETRIC_TYPES.has(link.relationship_type) ? '#9a6f43' : '#367d74', fill: 'none', 'stroke-width': 2 }); }); activePeople().filter(person => person._x != null).forEach(person => { add('rect', { x: person._x, y: person._y, width: 145, height: 124, rx: 16, fill: '#15313a', stroke: '#52666a' }); add('text', { x: person._x + 72, y: person._y + 78, fill: '#e7edf1', 'font-size': 14, 'text-anchor': 'middle' }, person.name); add('text', { x: person._x + 72, y: person._y + 98, fill: '#b4c7cd', 'font-size': 11, 'text-anchor': 'middle' }, person.birth || 'Birth year unknown'); }); download(new XMLSerializer().serializeToString(svg), `${state.tree.name.replace(/[^a-z0-9]+/gi,'-').toLowerCase()}.svg`, 'image/svg+xml'); }
  async function exportPng() {
    const tree = $('tree'); if (!tree || !state.tree || !tree.offsetWidth) return notify('Open a family tree before exporting PNG.', 'error');
    const scale = 3; const canvas = document.createElement('canvas'); canvas.width = Math.ceil(tree.offsetWidth * scale); canvas.height = Math.ceil(tree.offsetHeight * scale); const ctx = canvas.getContext('2d'); ctx.scale(scale, scale); ctx.fillStyle = '#06171d'; ctx.fillRect(0, 0, tree.offsetWidth, tree.offsetHeight);
    const roundedRect = (x, y, width, height, radius) => { ctx.beginPath(); ctx.moveTo(x + radius, y); ctx.arcTo(x + width, y, x + width, y + height, radius); ctx.arcTo(x + width, y + height, x, y + height, radius); ctx.arcTo(x, y + height, x, y, radius); ctx.arcTo(x, y, x + width, y, radius); ctx.closePath(); };
    state.links.filter(link => !link.deleted_at).forEach(link => { const a = state.people.find(person => person.id === link.parent_id), b = state.people.find(person => person.id === link.child_id); if (!a || !b || a._x == null || b._x == null) return; ctx.beginPath(); ctx.strokeStyle = SYMMETRIC_TYPES.has(link.relationship_type) ? '#9a6f43' : '#367d74'; ctx.lineWidth = 2; if (SYMMETRIC_TYPES.has(link.relationship_type)) { ctx.moveTo(a._x + 72, a._y + 62); ctx.lineTo(b._x + 72, b._y + 62); } else { ctx.moveTo(a._x + 72, a._y + 124); ctx.lineTo(a._x + 72, (a._y + 124 + b._y) / 2); ctx.lineTo(b._x + 72, (a._y + 124 + b._y) / 2); ctx.lineTo(b._x + 72, b._y); } ctx.stroke(); });
    activePeople().filter(person => person._x != null).forEach(person => { roundedRect(person._x, person._y, 145, 124, 16); ctx.fillStyle = '#15313a'; ctx.fill(); ctx.strokeStyle = '#52666a'; ctx.stroke(); ctx.fillStyle = '#e7edf1'; ctx.font = '14px system-ui'; ctx.textAlign = 'center'; ctx.fillText(person.name, person._x + 72, person._y + 78, 132); ctx.fillStyle = '#b4c7cd'; ctx.font = '11px system-ui'; ctx.fillText(person.birth || 'Birth year unknown', person._x + 72, person._y + 98, 132); });
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png')); if (!blob) throw Error('The browser could not create a PNG.'); download(blob, `${state.tree.name.replace(/[^a-z0-9]+/gi,'-').toLowerCase()}-high-resolution.png`, 'image/png');
  }
  function exportPdf() { exportPrint(); }
  function exportPrint() {
    if (!state.tree) return notify('Open a family tree before printing.', 'error');
    const popup = window.open('', '_blank');
    if (!popup) return notify('Allow pop-ups to print or save as PDF.', 'error');
    popup.opener = null;
    const doc = popup.document;
    doc.title = state.tree.name;
    const style = doc.createElement('style');
    style.textContent = 'body{font-family:Arial;color:#111}#tree{position:relative;zoom:1!important}.person{position:absolute;width:145px;height:124px;border:1px solid #333;padding:8px;text-align:center;overflow:hidden;box-sizing:border-box}.avatar{width:64px;height:64px;border-radius:50%;object-fit:cover}svg{position:absolute}';
    doc.head.append(style);
    const heading = doc.createElement('h1'); heading.textContent = state.tree.name;
    const tree = doc.importNode($('tree'), true);
    tree.querySelectorAll('button').forEach(button => button.remove());
    doc.body.replaceChildren(heading, tree);
    Promise.all([...tree.querySelectorAll('img')].map(img => img.decode?.().catch(() => {}))).then(() => { popup.focus(); popup.print(); });
  }
  function showExportDialog() { if (!state.tree) return notify('Open a family tree before exporting.', 'error'); $('exportDialog').showModal(); }
  async function prepareMediaFromZip(payload, zipFiles, idMap) {
    const result = { media: [], tags: [], uploaded: [], primaryPaths: new Map() };
    if (!zipFiles || !Array.isArray(payload.media)) return result;
    try {
      for (const source of payload.media) {
        const bytes = zipFiles[payload.media_files?.[source.id]];
        const sourceTags = (payload.media_tags || []).filter(tag => tag.media_id === source.id).map(tag => ({ media_id: null, person_id: idMap.get(tag.person_id) })).filter(tag => tag.person_id);
        const firstPerson = sourceTags[0]?.person_id;
        if (!bytes || !firstPerson) continue;
        const mediaId = crypto.randomUUID();
        const ext = (source.storage_path || source.title || 'memory.bin').split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
        const path = `${state.tree.id}/${firstPerson}/${mediaId}.${ext}`;
        const upload = await db.storage.from('family-photos').upload(path, new Blob([bytes], { type: source.mime_type || 'application/octet-stream' }), { upsert: false, contentType: source.mime_type || 'application/octet-stream' });
        if (upload.error) throw upload.error;
        result.uploaded.push(path);
        result.media.push({ id: mediaId, storage_path: path, media_type: source.media_type || 'photo', title: source.title || 'Imported memory', caption: source.caption || '', taken_date: source.taken_date || '', location: source.location || '', mime_type: source.mime_type || 'application/octet-stream', byte_size: bytes.byteLength, is_primary: Boolean(source.is_primary) });
        sourceTags.forEach(tag => result.tags.push({ media_id: mediaId, person_id: tag.person_id }));
        if (source.is_primary && (source.media_type === 'photo' || source.mime_type?.startsWith('image/'))) result.primaryPaths.set(firstPerson, path);
      }
      return result;
    } catch (error) {
      if (result.uploaded.length) await db.storage.from('family-photos').remove(result.uploaded);
      throw error;
    }
  }
  async function importData(event) {
    const file = event.target.files[0]; event.target.value = ''; if (!file || !editable() || !backupTools) return;
    let mediaPack = { media: [], tags: [], uploaded: [], primaryPaths: new Map() };
    try {
      let payload, zipFiles = null; const lower = file.name.toLowerCase();
      if (lower.endsWith('.zip')) { zipFiles = backupTools.readZip(await file.arrayBuffer()); const metadata = zipFiles['backup.json'] || zipFiles['metadata.json']; if (!metadata) throw Error('ZIP backup does not contain backup.json.'); payload = JSON.parse(new TextDecoder().decode(metadata)); }
      else if (lower.endsWith('.ged') || lower.endsWith('.gedcom')) payload = backupTools.parseGedcom(await file.text());
      else payload = JSON.parse(await file.text());
      const summary = backupTools.validateBackup(payload); if (!confirm(`Preview: ${summary.people} people, ${summary.relationships} relationships, ${summary.events} events, ${summary.media} media records. Import into the current tree and preserve existing data?`)) return;
      const idMap = new Map();
      const people = payload.people.map(person => { const id = crypto.randomUUID(); idMap.set(person.id, id); const { photo_url, photo_path, id: ignored, tree_id: ignoredTree, created_by: ignoredCreator, claimed_by: ignoredClaim, deleted_at, deleted_by, ...safePerson } = person; return { ...safePerson, id, photo_path: null }; });
      const relationships = payload.relationships.map(link => ({ id: crypto.randomUUID(), parent_id: idMap.get(link.parent_id || link.a), child_id: idMap.get(link.child_id || link.b), relationship_type: link.relationship_type || (link.type === 'spouse' ? 'spouse' : 'parent'), status: link.status || 'active', start_date: link.start_date || null, end_date: link.end_date || null, notes: link.notes || null })).filter(link => link.parent_id && link.child_id && link.parent_id !== link.child_id);
      const events = (payload.events || []).map(item => ({ id: crypto.randomUUID(), person_id: idMap.get(item.person_id), event_type: item.event_type || 'custom', title: item.title || 'Imported event', description: item.description || null, event_date: item.event_date || null, date_precision: item.date_precision || 'unknown', location: item.location || null, source: item.source || null })).filter(item => item.person_id);
      mediaPack = await prepareMediaFromZip(payload, zipFiles, idMap);
      mediaPack.primaryPaths.forEach((path, personId) => { const person = people.find(item => item.id === personId); if (person) person.photo_path = path; });
      const restored = await db.rpc('restore_backup_metadata', { p_tree_id: state.tree.id, p_people: people, p_relationships: relationships, p_events: events, p_media: mediaPack.media, p_media_tags: mediaPack.tags });
      if (restored.error) throw restored.error;
      await loadTree(state.tree.id); notify(`Import completed transactionally: ${people.length} people, ${relationships.length} relationships, ${events.length} events, ${mediaPack.media.length} media.`, 'success');
    } catch (error) {
      if (mediaPack.uploaded.length) await db.storage.from('family-photos').remove(mediaPack.uploaded);
      notify(error.message || 'Could not import backup. No partial relational import was committed.', 'error');
    }
  }

  function applyZoom() { if ($('tree')) $('tree').style.zoom = state.zoom; if ($('scale')) $('scale').textContent = `${Math.round(state.zoom * 100)}%`; }
  function fitTree() { const canvas = $('canvas'), tree = $('tree'); if (!canvas || !tree || !tree.offsetWidth) return; state.zoom = Math.min(1.8, Math.max(.2, Math.min((canvas.clientWidth - 30) / tree.offsetWidth, (canvas.clientHeight - 30) / tree.offsetHeight))); applyZoom(); canvas.scrollLeft = Math.max(0, (tree.offsetWidth * state.zoom - canvas.clientWidth) / 2); canvas.scrollTop = Math.max(0, (tree.offsetHeight * state.zoom - canvas.clientHeight) / 2); }
  async function toggleFullscreen() { const canvas = $('canvas'); if (!document.fullscreenElement) await canvas.requestFullscreen?.(); else await document.exitFullscreen?.(); }
  function toggleMiniMap() { let map = $('miniMap'); if (map) { map.remove(); return; } map = document.createElement('div'); map.id = 'miniMap'; map.className = 'mini-map'; map.append(makeButton('×', () => map.remove())); $('canvas').append(map); renderMiniMap(); }
  function renderMiniMap() { const map = $('miniMap'); if (!map) return; map.querySelectorAll('.mini-node').forEach(node => node.remove()); const width = Math.max(1, $('tree').offsetWidth), height = Math.max(1, $('tree').offsetHeight); activePeople().forEach(person => { const node = document.createElement('span'); node.className = 'mini-node'; node.style.left = `${Math.min(160, Math.max(0, (person._x || 0) / width * 160))}px`; node.style.top = `${Math.min(100, Math.max(0, (person._y || 0) / height * 100))}px`; map.append(node); }); }

  function wire() {
    injectStyles(); ensureDialogs();
    $('account').onclick = () => state.user ? showAccount() : showAuth(); $('signOut').onclick = async () => { const result = await db.auth.signOut(); if (result.error) text('authError', result.error.message); else { setSignedOut(); if ($('authDialog').open) $('authDialog').close(); } };
    $('authSwitch').onclick = () => showAuth(state.authMode === 'signup' ? 'signin' : 'signup'); $('authForm').onsubmit = event => submitAuth(event).catch(showError);
    $('addPerson').onclick = () => { try { openPerson(); } catch (error) { showError(error); alert(error.message || 'Unable to open person form'); } }; $('personCancel').onclick = () => $('personDialog').close(); $('personForm').onsubmit = event => savePerson(event).catch(showError);
    $('linkCancel').onclick = () => $('linkDialog').close(); $('linkForm').onsubmit = event => linkExisting(event).catch(showError); $('treeClose').onclick = () => $('treeDialog').close(); $('treeForm').onsubmit = event => manageTree(event).catch(showError); $('membersClose').onclick = () => $('membersDialog').close();
    $('treeNav').onclick = () => render(); $('peopleNav').onclick = () => { const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'People directory' })); activePeople().forEach(person => panel.append(makeButton(person.name, () => { state.selected = person.id; render(); }))); }; $('galleryNav').onclick = () => showMediaPanel(state.people.find(person => person.id === state.selected) || activePeople()[0] || { name: 'Family gallery' }); $('sampleNav').classList.add('hidden'); $('exportNav').onclick = showExportDialog; $('importNav').onclick = () => $('import').click(); $('import').onchange = event => importData(event); $('archivesNav').onclick = renderArchives; $('membersNav').onclick = () => showMembers().catch(showError);
    document.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => { state.mode = button.dataset.mode; document.querySelectorAll('[data-mode]').forEach(item => item.classList.toggle('on', item === button)); render(); }); $('zoomOut').onclick = () => { state.zoom = Math.max(.2, state.zoom - .1); applyZoom(); }; $('zoomIn').onclick = () => { state.zoom = Math.min(2, state.zoom + .1); applyZoom(); }; $('scale').onclick = () => { state.zoom = 1; applyZoom(); };
    $('search').oninput = event => { const query = event.target.value.trim().toLocaleLowerCase(); const matches = query ? activePeople().filter(person => [person.name, person.dhivehi_name, person.alternative_names, person.nickname, person.house, person.island, person.atoll, person.occupation].some(value => safe(value).toLocaleLowerCase().includes(query))) : []; if (matches.length === 1) { state.selected = matches[0].id; render(); document.querySelector('.person.active')?.scrollIntoView({ block:'center', inline:'center' }); } else if (matches.length > 1) { const panel = $('detail'); panel.replaceChildren(Object.assign(document.createElement('h2'), { textContent: `${matches.length} search results` })); const list = document.createElement('div'); list.className = 'search-results'; matches.forEach(person => list.append(makeButton(`${person.name}${person.birth ? ` · ${person.birth}` : ''}`, () => { state.selected = person.id; render(); }))); panel.append(list); } };
    $('calculatorDialog').querySelector('#calcClose').onclick = () => $('calculatorDialog').close(); $('calculatorDialog').querySelector('#calculatorForm').onsubmit = calculateRelationship; $('eventClose').onclick = () => $('eventDialog').close(); $('eventForm').onsubmit = event => saveEvent(event).catch(showError); $('mediaClose').onclick = () => $('mediaDialog').close(); $('mediaForm').onsubmit = event => saveMedia(event).catch(showError); $('toolClose').onclick = () => $('toolDialog').close(); $('exportClose').onclick = () => $('exportDialog').close(); $('exportJson').onclick = exportData; $('exportZip').onclick = () => exportZip().catch(showError); $('exportGedcom').onclick = exportGedcom; $('exportCsv').onclick = exportCsv; $('exportSvg').onclick = exportSvg; $('exportPng').onclick = () => exportPng().catch(showError); $('exportPdf').onclick = exportPdf; $('exportPrint').onclick = exportPrint;
    $('connectionsClose').onclick = () => $('connectionsDialog').close(); $('connectionsForm').onsubmit = event => requestConnection(event).catch(showError);
    $('authDialog').addEventListener('close', () => { $('email').disabled = false; $('password').disabled = false; });
    const toolbar = document.querySelector('#canvas .toolbar');
    if (toolbar) {
      toolbar.append(makeButton('Fit tree', fitTree), makeButton('Find selected', () => {
        const card = document.querySelector('#tree .person.active');
        if (card) card.scrollIntoView({block:'center',inline:'center',behavior:'auto'});
        else notify('Select a family member first.', 'error');
      }));
    }
    const canvas = $('canvas'); let drag = null; canvas.addEventListener('pointerdown', event => { if (event.pointerType !== 'mouse' || event.button !== 0 || event.target.closest('button,.person,.mini-map,input,select,textarea,a')) return; drag = [event.clientX, event.clientY, canvas.scrollLeft, canvas.scrollTop]; canvas.setPointerCapture(event.pointerId); }); canvas.addEventListener('pointermove', event => { if (drag) { canvas.scrollLeft = drag[2] + drag[0] - event.clientX; canvas.scrollTop = drag[3] + drag[1] - event.clientY; } }); const stopDrag = event => { drag = null; if (event?.pointerId != null && canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId); }; canvas.addEventListener('pointerup', stopDrag); canvas.addEventListener('pointercancel', stopDrag); canvas.addEventListener('lostpointercapture', () => { drag = null; }); canvas.addEventListener('wheel', event => { if (!event.ctrlKey) return; event.preventDefault(); state.zoom = Math.max(.2, Math.min(2, state.zoom + (event.deltaY < 0 ? .1 : -.1))); applyZoom(); }, { passive:false });
  }

  async function init() {
    setSignedOut(); if (!configured) return; wire();
    db.auth.onAuthStateChange((event, session) => { const previousUser = state.user?.id; if (previousUser && session && previousUser !== session.user.id) setSignedOut(); state.session = session; state.user = session?.user || null; if (session) $('account').textContent = `Signed in · ${session.user.email || 'Account'}`; if (event === 'PASSWORD_RECOVERY') { showAuth('reset'); return; } if (!session) { setSignedOut(); return; } if (event === 'INITIAL_SESSION' || (previousUser === session.user.id && state.schemaReady)) return; setTimeout(() => { if (state.user?.id === session.user.id) loadTrees().catch(requireSchema); }, 0); });
    const sessionResult = await db.auth.getSession(); if (sessionResult.error) throw sessionResult.error; if (state.authMode === 'reset') return; state.session = sessionResult.data.session; state.user = state.session?.user || null; if (state.user) await loadTrees();
  }

  let renewingPhotos = false;
  async function renewPhotos() {
    if (renewingPhotos || !state.user || !state.tree || document.hidden) return;
    const items = [...state.people, ...state.media];
    if (!items.some(item => (item.photo_path || item.storage_path) && (!item._photoExpiresAt || item._photoExpiresAt < Date.now() + 300000))) return;
    renewingPhotos = true;
    const treeId = state.tree.id;
    const oldUrls = new Map(items.map(item => [item, item.photo_url]));
    try {
      await hydrateMediaUrls();
      if (state.tree?.id !== treeId) return;
      const replacements = new Map(items.filter(item => oldUrls.get(item) && item.photo_url).map(item => [oldUrls.get(item), item.photo_url]));
      document.querySelectorAll('img[src],a[href],audio[src]').forEach(el => { const attr = el.tagName === 'A' ? 'href' : 'src'; const next = replacements.get(el.getAttribute(attr)); if (next) el.setAttribute(attr, next); });
    } finally { renewingPhotos = false; }
  }
  setInterval(() => renewPhotos().catch(console.warn), 60000);
  document.addEventListener('visibilitychange', () => renewPhotos().catch(console.warn));
  setInterval(()=>{if(!document.hidden)refreshNotifications().catch(console.warn);},60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshNotifications().catch(console.warn);});
  init().catch(requireSchema);
})();
