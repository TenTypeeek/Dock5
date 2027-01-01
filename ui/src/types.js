// The two kinds of server, offered when one is made and under its settings.
export const TYPES = [{ value: 'live', label: 'Production' }, { value: 'dev', label: 'Development' }];

export const typeNote = (type) => (type === 'dev'
  ? 'For building and testing. Held to 10 player slots, where custom clothing can be tried without Element Club.'
  : 'For your players. Up to 48 slots is free.');
