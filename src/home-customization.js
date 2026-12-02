/** Native details/summary supports opening from the keyboard without a script. */
export function initHomeCustomization() {
  const menu = document.getElementById('home-customize');
  if (!menu) return;
  const trigger = menu.querySelector('summary');
  menu.addEventListener('click', event => {
    if (event.target.closest('button')) {
      menu.open = false;
    }
  }, true);
  document.addEventListener('click', event => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener('focusin', event => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      menu.open = false;
      trigger.focus();
    }
  });
}
