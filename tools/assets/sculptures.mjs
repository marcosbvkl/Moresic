// Convert the museum's mobile GLBs to standard glTF for the bundled GLTFLoader.
// Run with Node after installing the packages listed in docs/assets/SCENES.md in build/qa.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require = createRequire(new URL('../../build/qa/package.json', import.meta.url));
const {NodeIO} = require('@gltf-transform/core');
const {ALL_EXTENSIONS} = require('@gltf-transform/extensions');
const draco = require('draco3dgltf');
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco.createDecoderModule(),
});
const file = rel => fileURLToPath(new URL('../../' + rel, import.meta.url));
for (const [source, name, label] of [
  ['apollo-cma', 'apollo', 'Head of Apollo • The Cleveland Museum of Art, 2023.108 • CC0'],
  ['terpsichore', 'muse', 'Terpsichore Lyran • Antonio Canova • The Cleveland Museum of Art, 1968.212 • CC0'],
]) {
  const doc = await io.read(file('build/art/' + source + '.glb'));
  const root = doc.getRoot();
  // Decode Draco at build time. The museum's custom IOR and specular layer target
  // a different viewer. Keep the photographed albedo, bump and roughness maps.
  for (const ext of root.listExtensionsUsed()) ext.dispose();
  for (const tex of root.listTextures()) {
    if (!tex.listParents().some(parent => parent !== root)) tex.dispose();
  }
  root.getAsset().copyright = label;
  const out = file('static/models/' + name + '.glb');
  await io.write(out, doc);
  const check = (await new NodeIO().read(out)).getRoot();
  const triangles = check.listMeshes().flatMap(m => m.listPrimitives())
    .reduce((sum, mesh) => sum + (mesh.getIndices() || mesh.getAttribute('POSITION')).getCount() / 3, 0);
  console.log(label, triangles, 'triangles', check.listTextures().map(t => [t.getName(), t.getSize()]));
}
