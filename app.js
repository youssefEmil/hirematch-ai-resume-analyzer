// ===== HireMatch Frontend App =====

function homeT(key) {
  return typeof t === 'function' ? t(key) : key;
}

function applyHomeI18n() {
  if (typeof applyI18n === 'function') applyI18n();
  updateJobsCountBadge();
}

function updateJobsCountBadge() {
  const badge = document.getElementById('jobsCount');
  if (!badge) return;
  const n = document.querySelectorAll('.job-card').length;
  if (getLocale() === 'ar') {
    if (n === 0) badge.textContent = homeT('jobsCount0') || 'لا وظائف';
    else if (n === 1) badge.textContent = homeT('jobsCount1') || 'وظيفة واحدة';
    else badge.textContent = (homeT('jobsCountN') || '{n} وظائف').replace('{n}', String(n));
  } else {
    badge.textContent = n + ' job' + (n !== 1 ? 's' : '');
  }
}

function initHomeLocale() {
  applyHomeI18n();
}

document.addEventListener('DOMContentLoaded', function () {
  initAuth(); // Run auth first to show/hide correct buttons
  initHomeLocale(); // Then translate everything
  loadJobs();
  initFilters();
  initSearch();
  initAdvancedFilters();
});

// ===== TOAST NOTIFICATIONS =====
function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  
  let icon = 'ℹ️';
  if (type === 'success') icon = '✅';
  if (type === 'error') icon = '❌';

  toast.innerHTML = `<span>${icon}</span> <span>${message}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('fade-out');
    toast.addEventListener('animationend', () => toast.remove());
  }, 4000);
}

function initials(name) {
  if (!name || !name.trim()) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}

// ===== AUTH STATE =====
function initAuth() {
  const user = JSON.parse(localStorage.getItem('hm_user') || 'null');
  const guestActions = document.getElementById('guestActions');
  const userActions = document.getElementById('userActions');
  const userBadge = document.getElementById('userBadge');
  const dashboardLink = document.getElementById('dashboardLink');
  const logoutBtn = document.getElementById('logoutBtn');

  if (user) {
    if (guestActions) guestActions.style.display = 'none';
    if (userActions) userActions.style.display = 'flex';
    if (userBadge) {
      if (user.type === 'company') {
        userBadge.innerHTML = '🏢';
        userBadge.title = user.name;
      } else {
        userBadge.textContent = initials(user.name);
      }
    }
    
    // Only show login toast once per session
    if (!sessionStorage.getItem('hm_welcome_shown')) {
      showToast(homeT('loginSuccess'), 'success');
      sessionStorage.setItem('hm_welcome_shown', 'true');
    }

    const heroDefault = document.getElementById('heroDefault');
    const heroWelcome = document.getElementById('heroWelcome');
    const welcomeHeading = document.getElementById('welcomeHeading');
    if (heroDefault && heroWelcome && welcomeHeading) {
      heroDefault.style.display = 'none';
      heroWelcome.style.display = 'block';
      welcomeHeading.innerHTML = homeT('welcomeBack').replace('{name}', `<span class="gradient-text">${user.name.split(' ')[0]}</span>`);
      fetchUserStats();
    }

    const profileLink = document.getElementById('profileLink');
    if (profileLink) profileLink.style.display = 'inline-block';
    if (dashboardLink) {
      dashboardLink.style.display = 'inline-block';
      dashboardLink.href = user.type === 'company' ? 'company-dashboard.html' : 'user-dashboard.html';
    }
  }

  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
      localStorage.removeItem('hm_token');
      localStorage.removeItem('hm_user');
      window.location.reload();
    });
  }
}

// ===== LOAD JOBS =====
let allJobs = [];
let currentFilter = 'all';

async function loadJobs(search = '') {
  const grid = document.getElementById('jobsGrid');
  const emptyState = document.getElementById('emptyState');
  if (!grid) return;

  grid.innerHTML = '<div class="loading-spinner"></div>';

  try {
    let url = '/api/jobs';
    const params = [];
    if (search) params.push('search=' + encodeURIComponent(search));
    if (currentFilter !== 'all') params.push('category=' + currentFilter);
    
    const loc = document.getElementById('filterLocation')?.value;
    const sal = document.getElementById('filterSalary')?.value;
    if (loc && loc !== 'all') params.push('location=' + loc);
    if (sal && sal !== '0') params.push('salary=' + sal);

    if (params.length) url += '?' + params.join('&');

    const res = await fetch(url);
    const jobs = await res.json();
    allJobs = jobs;

    if (!jobs.length) {
      grid.innerHTML = '';
      if (emptyState) emptyState.style.display = 'block';
      updateJobsCountBadge();
      return;
    }

    if (emptyState) emptyState.style.display = 'none';
    grid.innerHTML = '';
    jobs.forEach((job, i) => {
      const card = createJobCard(job, i);
      grid.appendChild(card);
    });
    updateJobsCountBadge();
  } catch (err) {
    grid.innerHTML = `
      <div style="grid-column:1/-1; text-align:center; padding:60px; color:var(--text-3)">
        <div style="font-size:3rem; margin-bottom:16px">⚠️</div>
        <h3 style="color:var(--text-2); margin-bottom:8px">Server not connected</h3>
        <p>Make sure the server is running: <code style="background:var(--surface-2);padding:4px 8px;border-radius:6px">node server.js</code></p>
      </div>`;
    updateJobsCountBadge();
  }
}

function createJobCard(job, index) {
  const card = document.createElement('div');
  card.className = 'job-card';
  card.style.animationDelay = index * 0.05 + 's';
  card.setAttribute('role', 'link');
  card.setAttribute('tabindex', '0');
  card.setAttribute(
    'aria-label',
    `${job.title} — ${job.companyName || ''}. ${homeT('applyBtn').replace(/→/g, '').trim()}`
  );

  const imgHtml = job.imageUrl
    ? `<img src="${job.imageUrl}" alt="${job.title}" class="job-card-img">`
    : `<div class="job-card-img-placeholder" aria-hidden="true">🏢</div>`;

  const skillsHtml = job.skills
    ? job.skills
        .split(',')
        .slice(0, 3)
        .map((s) => `<span class="tag">${s.trim()}</span>`)
        .join('')
    : '';

  const applyLabel = homeT('applyBtn');

  card.innerHTML = `
    ${imgHtml}
    <div class="job-card-body">
      <div class="job-card-company">${job.companyName}</div>
      <div class="job-card-title">${job.title}</div>
      <div class="job-card-desc">${job.description}</div>
      <div class="job-card-footer">
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <span class="tag tag-cat">${job.category}</span>
          ${skillsHtml}
        </div>
        <button type="button" class="btn-apply">${applyLabel}</button>
      </div>
    </div>
  `;

  const go = () => {
    window.location.href = 'job.html?id=' + job._id;
  };

  card.querySelector('.btn-apply').addEventListener('click', (e) => {
    e.stopPropagation();
    go();
  });

  card.addEventListener('click', go);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      go();
    }
  });

  return card;
}

// ===== FILTERS =====
function initFilters() {
  const btns = document.querySelectorAll('.filter-btn');
  btns.forEach(btn => {
    btn.addEventListener('click', () => {
      btns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentFilter = btn.dataset.filter;
      loadJobs(document.getElementById('searchInput')?.value || '');
    });
  });
}

// ===== SEARCH =====
function initSearch() {
  const input = document.getElementById('searchInput');
  const btn = document.getElementById('searchBtn');
  if (!input) return;

  let timeout;
  input.addEventListener('input', () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => loadJobs(input.value), 400);
  });
  if (btn) btn.addEventListener('click', () => loadJobs(input.value));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadJobs(input.value); });
}

// ===== ADVANCED FILTERS =====
function initAdvancedFilters() {
  const loc = document.getElementById('filterLocation');
  const sal = document.getElementById('filterSalary');
  if (!loc || !sal) return;

  [loc, sal].forEach(el => {
    el.addEventListener('change', () => {
      loadJobs(document.getElementById('searchInput')?.value || '');
    });
  });
}

async function fetchUserStats() {
  const token = localStorage.getItem('hm_token');
  if (!token) return;
  try {
    const [appsRes, savedRes] = await Promise.all([
      fetch('/api/applications/me', { headers: { 'Authorization': 'Bearer ' + token } }),
      fetch('/api/jobs/saved', { headers: { 'Authorization': 'Bearer ' + token } })
    ]);
    
    if (appsRes.ok && savedRes.ok) {
      const apps = await appsRes.json();
      const saved = await savedRes.json();
      
      const elApps = document.getElementById('statApplied');
      const elSaved = document.getElementById('statSaved');
      const elScore = document.getElementById('statScore');

      if (elApps) elApps.textContent = apps.length;
      if (elSaved) elSaved.textContent = saved.length;
      
      const scoredApps = apps.filter(a => a.score > 0);
      if (elScore && scoredApps.length > 0) {
        const avg = Math.round(scoredApps.reduce((acc, curr) => acc + curr.score, 0) / scoredApps.length);
        elScore.textContent = avg + '/10';
      }
    }
  } catch (err) {
    console.error('Failed to fetch user stats', err);
  }
}
