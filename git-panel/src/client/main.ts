import { createApp } from 'vue';
import './styles/tokens.css';
import { installOrcaBridge } from './orca/bridge';
import App from './App.vue';

// No-op under Antigravity; under SevMind it wires `window.sidecar` to the plugin worker before mount.
installOrcaBridge();

createApp(App).mount('#app');
