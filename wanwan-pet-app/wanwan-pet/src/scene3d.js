// 按需加载的 3D 场景模块（three.js + three-vrm + GLTFLoader）。
// 默认 2D 形象不触发本脚本；只有切到 3D 或打开模型管理时才注入。
import * as scene from './scene.js';

globalThis.WanwanScene3D = scene;
