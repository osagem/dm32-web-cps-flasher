# Generador del sitio

Scripts que construyen este sitio a partir del árbol derivado del firmware
([DM32-nxdn-p25](https://github.com/donttellmeimcute/DM32-nxdn-p25), `build/radiofoundry-p25/site`) con el
generador de RadioFoundry. Se ejecutan en Linux/WSL con el árbol ya compilado:

- `gen.sh`: empaqueta la imagen con `tools/release.py` (rechaza imágenes con códec), adapta el generador a la DM-32UV
  (`patch_tree.py`, `build_dm32.py`, `templates/`, `i18n/`) y escribe el sitio. Variables: `SRC`, `BUILD`, `OUT`, `W`.
  Con `DIST` (la carpeta de una release del CI de DM32-nxdn-p25: `.bin`, `.json`, `SHA256SUMS`) no empaqueta nada y
  usa esa imagen tal cual; así se genera desde la base actual (`SRC` = su árbol `build/current`).
- `test.sh`: tests JS del sitio (`site/tests`) sobre el árbol original, el adaptado y la salida recortada.
- `adapt_tests.py`: adapta en la copia de prueba los textos del aviso AMBE (DMR/NXDN) y los dos idiomas del sitio. Solo se omiten cuatro comprobaciones de la interfaz de compilación personalizada que este flasher no ofrece; el árbol original las ejecuta. `test.sh` devuelve error si falla cualquier prueba aplicable.
- `test_p25_data.py` y `test_updates.mjs`: verifican que las funciones anunciadas coincidan con la imagen y que una instalación posterior en la misma pestaña consulte y verifique la versión nueva.
- `audit.py SITIO CODEC_BIN`: comprueba que ningún archivo del sitio contiene bytes del códec AMBE.
- `p25_data.py SITIO`: da nombre y ayuda a las funciones P25/NXDN en `data/features.json` y las añade a las variantes
  de la DM-32UV en `data/radios.json` (el árbol de RadioFoundry no las trae). `gen.sh` lo ejecuta.

`gen.sh` copia el sitio nuevo **encima** del repositorio (ya no lo borra: `.git`, `android/` y `generator/` se quedan) y
conserva el CSS del repositorio (`static/css`, el aspecto propio). La pestaña de Throne y los textos de voz/códec del
flasher salen de `templates/base.html` e `i18n/`.

`gen.sh` copia `repo/` (README, LICENSE, NOTICE, `tools/set_firmware.py`) sobre la salida; en este repositorio esos
archivos están en la raíz. Para cambiar solo la imagen basta `tools/set_firmware.py`.

## Capa del editor para la DM-32UV

`tools/bluetooth_cps.py` toma el editor del ZIP publicado y le aplica las capas propias de este sitio: conexión
en serie y BLE (adaptador GATT), correcciones del editor (CSV, clave P25, lazos de reintento, scrambler NXDN,
tono de arranque, opciones de radio y modo AUTO) y la limpieza de la DM-32UV, que retira los módulos de otras
familias y conserva solo lo alcanzable desde `editor/app.js`. `tools/sync_cps.py` verifica el ZIP publicado antes de
aplicar esa capa y ejecutar las pruebas sobre los módulos exactos que se publicarán. El resultado queda en
`static/cps/<digest>/` y `editor_digest` de `data/cps-release.json` identifica el árbol resultante, donde las
importaciones relativas no necesitan otro hash de consulta.

Para aplicar o actualizar la capa sobre el editor actual:

```sh
python3 tools/bluetooth_cps.py
node --test tests/*.test.mjs
python3 tools/offline_zip.py
python3 tools/make_pwa.py --worker-only
```

Las pruebas incluyen notificaciones fragmentadas, escrituras serializadas, pérdida de conexión, límites de colas,
lectura/escritura/verificación de codeplug por GATT simulado y la ventana de una sola petición del CPS rápido.
El flasher no usa este transporte; el enlace BLE de la DM-32UV se emplea para el CPS y la actualización de
satélites. La comprobación con un radio físico sigue pendiente.
