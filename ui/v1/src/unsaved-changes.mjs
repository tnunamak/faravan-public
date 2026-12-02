export function guardBeforeUnload(win, canLeave = () => false) {
  const unload = event => {
    if (canLeave()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  win.addEventListener('beforeunload', unload);
  return () => win.removeEventListener('beforeunload', unload);
}
