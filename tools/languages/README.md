# Compilar firmware en cinco idiomas

[English instructions](README.en.md)

Para instalar **Full** en inglés, selecciona la DM-32UV, **Full** y luego **English** en el idioma del firmware. Los cinco idiomas están disponibles para todos los perfiles publicados.

La descarga incluye las imágenes ya compiladas. Para usarlas abre **Abrir flasher.cmd** en Windows o ejecuta **python3 tools/serve_flasher.py** desde la raíz del proyecto. La instalación requiere un navegador con Web Serial o WebUSB. Antes de escribir verifica modelo, potencia y banda. Conserva una copia del codeplug, la calibración y el firmware de fábrica.

En la cabecera se elige el idioma de la web. En **Instalar → Firmware** y en **Actualizar**, la variante y el idioma de la radio se seleccionan por separado. Al cambiar de idioma se descarta cualquier archivo previamente seleccionado. La web usa las imágenes verificadas del catálogo. Para combinaciones personalizadas sin imagen publicada muestra el comando de compilación local. La web no modifica un archivo externo que cargues manualmente.

| Código | Idioma |
| --- | --- |
| es | Español |
| ru | Русский |
| ja | 日本語 |
| ko | 한국어 |
| en | English |

En japonés, coreano y ruso, Bubbles usa los glifos de Unifont para medir y dibujar el texto.

En el editor de canales y en el VFO, **NXDN Scrambler** aparece como **NXDN-S** después de NXDN 9600.
En el VFO, abre el menú rápido y usa **4** para elegir el modo, **3** para seleccionar el identificador de una clave cargada con el CPS y **9** para cambiar entre 4800 y 9600 bit/s. Sin una clave válida, NXDN-S bloquea la transmisión.

## Cobertura

| Modelo en el flasher | Identificador de compilación | Variantes |
| --- | --- | --- |
| Baofeng DM-32UV | dm32 | full, incluidas las combinaciones de módulos |

## Generar imágenes

Usa Linux o WSL, preferentemente en una carpeta del sistema de archivos de Linux. Se necesitan Git, Python 3.11 o superior, GNU Make, GCC y G++ para las pruebas locales y el compilador cruzado en PATH. La preparación descarga desde GitHub las revisiones fijadas y sus submódulos. No necesita una radio conectada.

| Placa | Compilador empleado |
| --- | --- |
| DM-32UV | csky-elf-gcc 14.3.0 |

Ejecuta estos ejemplos desde la raíz del flasher. La opción --cross admite también un prefijo absoluto que termine en guion. Sin --lang se generan los cinco idiomas de esa variante.

~~~sh
python3 tools/languages/build.py --board dm32 --variant full --lang es ru ja
python3 tools/languages/build.py --board dm32 --variant full --lang ko
~~~

Los identificadores válidos de placa y variante están en **data/releases.json**. Para listar todas las combinaciones del catálogo usa:

~~~sh
python3 -c 'import json; print(*[(r["board"], r["variant"]) for r in json.load(open("data/releases.json"))["releases"]], sep="\n")'
~~~

Cada imagen incluye un idioma fijo para aprovechar el espacio disponible. Los archivos es.json, ru.json, ja.json y ko.json complementan las cadenas originales de RadioFoundry. Se conserva el catálogo español nativo donde hay traducciones vigentes. Los textos no traducibles conservan sus claves. Los subconjuntos de GNU Unifont 16.0.04 están en unifont.hex y unifont-jp.hex. Consulta UNIFONT-LICENSE.txt. Si amplías el catálogo añade también los caracteres necesarios. El formato compacto sirve para las etiquetas incluidas y no implementa Unicode general para nombres importados.

## Procedencia y validación

El constructor toma git_full, la placa física y las opciones de cada manifiesto. prepare.py descarga la revisión del [DM-32UV](https://github.com/donttellmeimcute/DM32-nxdn-p25) y aplica los parches de la placa antes del cambio de idioma. La opción avanzada --tree requiere un árbol de compilación exclusivo, preparado para la placa y variante exactas, y lo modifica. No reutilices un árbol de otra configuración.

En la DM-32UV, GitHub Actions genera el paquete de idiomas con los manifiestos de cada versión publicada. El flasher conserva la versión anterior hasta verificar los cinco idiomas de cada perfil. Las pruebas de publicación validan también las opciones de hardware de cada variante.

La salida predeterminada de build.py se guarda en **firmware/languages/placa/variante/idioma** y actualiza el índice. Si cambia una versión base hay que regenerar las variantes afectadas. Se comprueban la huella de la base, la variante y la versión para evitar mezclar imágenes. La opción --partial de index.py permite publicar sólo las disponibles tras retirar las carpetas obsoletas. En localhost la web usa el catálogo incluido.

Para validar la matriz completa usa Python y Node.js 24. Vuelve a generar el servicio de caché después de modificar la web.

~~~sh
python3 tools/languages/index.py
node --test generator/firmware-languages.test.mjs tests/custom-modes.test.mjs
python3 tools/make_pwa.py --worker-only
~~~

Cada compilación de RadioFoundry ejecuta stack-check y el empaquetado del proyecto. Algunos perfiles reducidos del DM-32UV requieren 128 o 192 bytes adicionales de pila durante el arranque. La reserva de memoria se incrementa en la misma cantidad y se mantienen las comprobaciones de tamaño. El resultado individual puede variar con el enlazado. Comprueba su propio manifiesto SHA-256.
