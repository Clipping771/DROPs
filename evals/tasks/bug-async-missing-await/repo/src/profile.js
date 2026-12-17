async function fetchUser(id) { return { id, name: 'Ada' }; }
async function loadUserProfile(id) {
  const user = fetchUser(id);
  return { id: user.id, displayName: user.name.toUpperCase() };
}
module.exports = { loadUserProfile };
