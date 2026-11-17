/* ========================================
   SANGAI — JavaScript
   ======================================== */

const authApiBase = (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ? `${location.protocol}//${location.hostname}:5000`
  : '';

// --- Navbar scroll effect ---
const navbar = document.getElementById('navbar');
if (navbar) {
  window.addEventListener('scroll', () => {
    if (window.scrollY > 40) {
      navbar.classList.add('scrolled');
    } else {
      navbar.classList.remove('scrolled');
    }
  });
}

// --- Mobile hamburger ---
const hamburger = document.getElementById('hamburger');
const navLinks = document.getElementById('navLinks');
if (hamburger && navLinks) {
  hamburger.addEventListener('click', () => {
    navLinks.classList.toggle('open');
    hamburger.classList.toggle('active');
  });

  // Close menu when a link is clicked
  navLinks.querySelectorAll('.nav-link').forEach(link => {
    link.addEventListener('click', () => {
      navLinks.classList.remove('open');
      hamburger.classList.remove('active');
    });
  });
}

// --- Scroll reveal animation ---
const revealElements = document.querySelectorAll('.reveal');
if (revealElements.length > 0) {
  const revealObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        revealObserver.unobserve(entry.target);
      }
    });
  }, { threshold: 0.15 });

  revealElements.forEach(el => revealObserver.observe(el));
}

// --- Category card click feedback ---
document.querySelectorAll('.category-card').forEach(card => {
  card.addEventListener('click', () => {
    card.style.transform = 'scale(0.95)';
    setTimeout(() => {
      card.style.transform = '';
    }, 150);
  });
});

// --- Search button click ---
const searchBtn = document.getElementById('searchBtn');
if (searchBtn) {
  searchBtn.addEventListener('click', () => {
    const location = document.getElementById('searchLocation')?.value;
    const date = document.getElementById('searchDate')?.value;
    if (!location) {
      document.getElementById('searchLocation')?.focus();
      return;
    }
    // Placeholder — future: navigate to search results
    alert(`Searching companions in "${location}"${date ? ` on ${date}` : ''}...`);
  });
}


// ===== AUTH STATE MANAGEMENT =====
(function initAuthState() {
  const navAuthButtons = document.getElementById('navAuthButtons');
  const navUserProfile = document.getElementById('navUserProfile');
  const navAvatarBtn = document.getElementById('navAvatarBtn');
  const navDropdown = document.getElementById('navDropdown');
  const navLogoutBtn = document.getElementById('navLogoutBtn');

  const authSuccessMessage = sessionStorage.getItem('sangai_auth_success');
  if (authSuccessMessage) {
    sessionStorage.removeItem('sangai_auth_success');
    const successToast = document.getElementById('authSuccessToast');
    if (successToast) {
      successToast.textContent = authSuccessMessage;
      successToast.classList.add('show');
      window.setTimeout(() => successToast.classList.remove('show'), 3500);
    }
  }

  if (!navAuthButtons || !navUserProfile) return;

  // Check if user is logged in
  let currentUser = null;
  try {
    currentUser = JSON.parse(localStorage.getItem('sangai_current_user'));
  } catch (e) {
    currentUser = null;
  }

  if (currentUser && currentUser.name) {
    // Show user profile, hide auth buttons
    navAuthButtons.classList.add('hidden');
    navUserProfile.classList.remove('hidden');

    // Set avatar initials
    const initial = currentUser.name.charAt(0).toUpperCase();
    const navAvatarInitial = document.getElementById('navAvatarInitial');
    const dropdownAvatarInitial = document.getElementById('dropdownAvatarInitial');
    const dropdownName = document.getElementById('dropdownName');
    const dropdownEmail = document.getElementById('dropdownEmail');

    if (navAvatarInitial) navAvatarInitial.textContent = initial;
    if (dropdownAvatarInitial) dropdownAvatarInitial.textContent = initial;
    if (dropdownName) dropdownName.textContent = currentUser.name;
    if (dropdownEmail) {
      dropdownEmail.textContent = currentUser.email || currentUser.phone || currentUser.provider || '';
    }
  } else {
    // Show auth buttons, hide user profile
    navAuthButtons.classList.remove('hidden');
    navUserProfile.classList.add('hidden');
  }

  // Toggle dropdown
  if (navAvatarBtn && navDropdown) {
    navAvatarBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      navDropdown.classList.toggle('open');
    });

    // Close dropdown when clicking outside
    document.addEventListener('click', (e) => {
      if (!navUserProfile.contains(e.target)) {
        navDropdown.classList.remove('open');
      }
    });
  }

  // Sign out
  if (navLogoutBtn) {
    navLogoutBtn.addEventListener('click', async () => {
      try {
        await fetch(`${authApiBase}/api/auth/logout`, { method: 'POST', credentials: 'include' });
      } catch (error) {
        console.error('Unable to reach the authentication server during sign out.', error);
      }
      localStorage.removeItem('sangai_current_user');
      navDropdown.classList.remove('open');
      navAuthButtons.classList.remove('hidden');
      navUserProfile.classList.add('hidden');
      // Optionally redirect to home
      window.location.reload();
    });
  }
})();
