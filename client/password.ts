const password = document.getElementById('password') as HTMLInputElement;
const toggle = document.getElementById('show-password') as HTMLButtonElement;

// hidden in the markup because it does nothing without this script
toggle.hidden = false;
toggle.addEventListener('click', () => {
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  toggle.textContent = show ? 'Hide' : 'Show';
  toggle.setAttribute('aria-pressed', String(show));
  password.focus();
});
