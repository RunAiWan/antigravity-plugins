import { createApp } from 'vue';
import './styles/tokens.css';
import { installSevMindBridge } from './orca/bridge';
import App from './App.vue';

// No-op under Antigravity; under SevMind it wires `window.sidecar` to the plugin worker before mount.
installSevMindBridge();

createApp(App).mount('#app');
