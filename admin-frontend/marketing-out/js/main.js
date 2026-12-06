// MikroTik Billing — Marketing Site JS
document.addEventListener('DOMContentLoaded', () => {
  const navToggle = document.getElementById('navToggle');
  const navLinks = document.querySelector('.nav-links');

  if (navToggle && navLinks) {
    navToggle.addEventListener('click', () => {
      navLinks.style.display = navLinks.style.display === 'flex' ? 'none' : 'flex';
    });
  }

  // Close mobile menu on resize
  window.addEventListener('resize', () => {
    if (window.innerWidth > 768 && navLinks) {
      navLinks.style.display = 'flex';
    }
  });
});
