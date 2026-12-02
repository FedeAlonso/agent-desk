document.documentElement.dataset.theme = localStorage.getItem('theme') === 'light' ? 'light' : 'dark';
const savedPalette = localStorage.getItem('palette');
document.documentElement.dataset.palette = ['blue', 'pink'].includes(savedPalette) ? savedPalette : 'green';
