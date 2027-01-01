const password = document.getElementById('password') as HTMLInputElement;
const toggle = document.getElementById('show-password') as HTMLInputElement;

// hidden in the markup because it does nothing without this script
toggle.parentElement!.hidden = false;
toggle.addEventListener('change', () => {
  password.type = toggle.checked ? 'text' : 'password';
});
