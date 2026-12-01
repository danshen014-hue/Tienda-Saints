const STORAGE_KEY = 'electropos-data-v3';
const LEGACY_STORAGE_KEY = 'electropos-data-v2';
const INVENTORY_SEED_VERSION = 1;
const defaultData = {
    inventario: Array.isArray(window.INVENTORY_SEED) ? window.INVENTORY_SEED : [],
    contactos: [],
    cuentasPorCobrar: [],
    wifiSuscripciones: [],
    contratos: [],
    caja: { ingresos: [], egresos: [] }
};

function nuevoId(prefijo) {
    return `${prefijo}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function claveContacto(nombre, whatsapp) {
    const telefono = String(whatsapp || '').replace(/\D/g, '');
    return telefono ? `tel:${telefono}` : `nombre:${String(nombre || '').trim().toLocaleLowerCase()}`;
}

function cargarDatos() {
    const guardado = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!guardado) return { ...defaultData, requiresSave: true, inventorySeedVersion: INVENTORY_SEED_VERSION };

    try {
        const guardados = JSON.parse(guardado);
        const importarSemilla = guardados.inventorySeedVersion !== INVENTORY_SEED_VERSION;
        const inventarioGuardado = Array.isArray(guardados.inventario) ? guardados.inventario : [];
        let inventario = inventarioGuardado;
        if (importarSemilla && Array.isArray(window.INVENTORY_SEED)) {
            const porCodigo = new Map(inventarioGuardado.map(producto => [producto.codigo, producto]));
            const codigosImportados = new Set(window.INVENTORY_SEED.map(producto => producto.codigo));
            inventario = window.INVENTORY_SEED.map(producto => {
                const anterior = porCodigo.get(producto.codigo);
                return anterior ? {
                    ...producto,
                    stock: Number.isInteger(anterior.stock) ? anterior.stock : producto.stock,
                    stockMinimo: anterior.stockMinimo == null ? producto.stockMinimo : anterior.stockMinimo
                } : producto;
            }).concat(inventarioGuardado.filter(producto => !codigosImportados.has(producto.codigo)));
        }

        const contactos = Array.isArray(guardados.contactos) ? guardados.contactos : [];
        const buscarOCrearContacto = (nombre, whatsapp) => {
            if (!nombre) return null;
            const clave = claveContacto(nombre, whatsapp);
            let contacto = contactos.find(item => claveContacto(item.nombre, item.whatsapp) === clave);
            if (!contacto) {
                contacto = { id: nuevoId('cli'), nombre, whatsapp: whatsapp || '', notas: '' };
                contactos.push(contacto);
            }
            return contacto;
        };
        const deudasAnteriores = Array.isArray(guardados.cuentasPorCobrar)
            ? guardados.cuentasPorCobrar
            : (Array.isArray(guardados.clientes) ? guardados.clientes : [])
                .filter(item => Number(item.deuda) > 0)
                .map(item => ({ ...item, saldo: Number(item.deuda), total: Number(item.deuda) }));
        const cuentasPorCobrar = deudasAnteriores.map((cuenta, index) => {
            const contacto = buscarOCrearContacto(cuenta.nombre || 'Cliente', cuenta.whatsapp);
            return {
                ...cuenta,
                id: cuenta.id || nuevoId(`cta${index}`),
                contactoId: cuenta.contactoId || (contacto && contacto.id),
                concepto: cuenta.concepto || 'Saldo anterior',
                saldo: cuenta.saldo == null ? Number(cuenta.deuda) || 0 : Number(cuenta.saldo),
                total: cuenta.total == null ? Number(cuenta.deuda) || 0 : Number(cuenta.total),
                fechaCreacion: cuenta.fechaCreacion || new Date().toISOString(),
                fechaVencimiento: cuenta.fechaVencimiento || ''
            };
        });
        const wifiSuscripciones = (Array.isArray(guardados.wifiSuscripciones) ? guardados.wifiSuscripciones : []).map(suscripcion => {
            const contacto = buscarOCrearContacto(suscripcion.cliente || suscripcion.nombre || 'Cliente WiFi', suscripcion.whatsapp);
            const due = suscripcion.fechaProximoPago || fechaISOEnDias(30);
            return {
                ...suscripcion,
                id: suscripcion.id || nuevoId('wifi'),
                contactoId: suscripcion.contactoId || (contacto && contacto.id),
                cuotaMensual: Number(suscripcion.cuotaMensual || 100),
                fechaProximoPago: due,
                estado: suscripcion.estado || 'activo'
            };
        });
        return {
            ...defaultData,
            ...guardados,
            inventario,
            contactos,
            cuentasPorCobrar,
            wifiSuscripciones,
            contratos: Array.isArray(guardados.contratos) ? guardados.contratos : [],
            caja: { ...defaultData.caja, ...guardados.caja },
            inventorySeedVersion: INVENTORY_SEED_VERSION,
            requiresSave: importarSemilla || !localStorage.getItem(STORAGE_KEY)
        };
    } catch (error) {
        console.error('No se pudieron leer los datos guardados del POS.', error);
        alert('No se pudieron leer los datos guardados. Se iniciará una sesión nueva; revisa la consola antes de continuar.');
        return JSON.parse(JSON.stringify(defaultData));
    }
}

const datos = cargarDatos();
let inventario = datos.inventario;
let contactos = datos.contactos;
let cuentasPorCobrar = datos.cuentasPorCobrar;
let wifiSuscripciones = datos.wifiSuscripciones;
let contratos = datos.contratos;
let caja = datos.caja;
let carrito = [];
let productoEditando = null;
let materialesTemporales = [];
let destinoClienteModal = '';

function guardarDatos() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
        inventorySeedVersion: INVENTORY_SEED_VERSION,
        inventario, contactos, cuentasPorCobrar, wifiSuscripciones, contratos, caja
    }));
}

function fechaISOEnDias(dias) {
    const fecha = new Date();
    fecha.setDate(fecha.getDate() + dias);
    return `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}-${String(fecha.getDate()).padStart(2, '0')}`;
}

function escaparHTML(valor) {
    return String(valor == null ? '' : valor).replace(/[&<>"']/g, caracter => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[caracter]);
}

function normalizarBusqueda(valor) {
    return String(valor || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();
}

function crearBuscadorSeleccion({ inputId, resultsId, opciones, onSelect = () => {}, onInput, onEnterWithoutSelection, clearOnSelect }) {
    const input = document.getElementById(inputId);
    const results = document.getElementById(resultsId);
    let coincidencias = [];
    let activo = -1;

    function cerrar() {
        results.classList.remove('visible');
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
        activo = -1;
    }

    function seleccionar(indice) {
        const opcion = coincidencias[indice];
        if (!opcion) return;
        input.value = opcion.nombre;
        if (opcion.valor != null) input.dataset.selectedId = opcion.valor;
        if (opcion.valorSeleccionado != null) input.dataset.selectedValue = opcion.valorSeleccionado;
        cerrar();
        onSelect(opcion);
        if (clearOnSelect) {
            input.value = '';
            delete input.dataset.selectedId;
            delete input.dataset.selectedValue;
        }
    }

    function renderizar() {
        const consulta = normalizarBusqueda(input.value.trim());
        coincidencias = opciones().filter(opcion => {
            const texto = normalizarBusqueda(opcion.busqueda || `${opcion.nombre} ${opcion.detalle || ''}`);
            return !consulta || texto.includes(consulta);
        }).slice(0, 8);
        activo = -1;
        input.removeAttribute('aria-activedescendant');
        results.innerHTML = coincidencias.length
            ? coincidencias.map((opcion, indice) => `
                <button type="button" class="search-result" id="${resultsId}-option-${indice}" role="option" aria-selected="false" data-option-index="${indice}">
                    <span><strong>${escaparHTML(opcion.nombre)}</strong><small>${escaparHTML(opcion.detalle || '')}</small></span>
                    ${opcion.extra ? `<b>${escaparHTML(opcion.extra)}</b>` : ''}
                </button>`).join('')
            : '<p class="search-empty">No se encontraron coincidencias.</p>';
        results.classList.add('visible');
        input.setAttribute('aria-expanded', 'true');
    }

    function activar(indice) {
        const botones = results.querySelectorAll('[data-option-index]');
        if (!botones.length) return;
        activo = (indice + botones.length) % botones.length;
        botones.forEach((boton, index) => {
            boton.classList.toggle('active', index === activo);
            boton.setAttribute('aria-selected', index === activo ? 'true' : 'false');
        });
        input.setAttribute('aria-activedescendant', `${resultsId}-option-${activo}`);
    }

    input.addEventListener('input', () => {
        if (input.dataset.selectedId || input.dataset.selectedValue) {
            if (onInput) onInput();
        }
        delete input.dataset.selectedId;
        delete input.dataset.selectedValue;
        renderizar();
    });
    input.addEventListener('focus', renderizar);
    input.addEventListener('keydown', evento => {
        if (evento.key === 'ArrowDown' && results.classList.contains('visible')) {
            evento.preventDefault();
            activar(activo + 1);
        } else if (evento.key === 'ArrowUp' && results.classList.contains('visible')) {
            evento.preventDefault();
            activar(activo < 0 ? coincidencias.length - 1 : activo - 1);
        } else if (evento.key === 'Enter') {
            if (activo >= 0) {
                evento.preventDefault();
                seleccionar(activo);
            } else if (coincidencias.length === 1) {
                evento.preventDefault();
                seleccionar(0);
            } else if (onEnterWithoutSelection && onEnterWithoutSelection(input.value.trim())) {
                evento.preventDefault();
            }
        } else if (evento.key === 'Escape') {
            cerrar();
        }
    });
    results.addEventListener('mousedown', evento => {
        if (evento.target.closest('[data-option-index]')) evento.preventDefault();
    });
    results.addEventListener('click', evento => {
        const boton = evento.target.closest('[data-option-index]');
        if (boton) seleccionar(Number(boton.dataset.optionIndex));
    });
    input.addEventListener('blur', () => window.setTimeout(cerrar, 120));
}

function formatoBs(monto) {
    return `Bs. ${Number(monto || 0).toFixed(2)}`;
}

function cambiarVista(vista, boton) {
    document.querySelectorAll('.view').forEach(elemento => elemento.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach(elemento => elemento.classList.remove('active'));
    document.getElementById(`view-${vista}`).classList.add('active');
    const activo = boton || document.querySelector(`.nav-btn[data-view="${vista}"]`);
    if (activo) activo.classList.add('active');

    const titulos = {
        pos: 'Punto de venta', inventario: 'Inventario', clientes: 'Clientes y cuentas',
        wifi: 'Suscripciones WiFi', servicios: 'Servicios y cotizaciones',
        caja: 'Control de caja', reportes: 'Reportes'
    };
    document.getElementById('page-title').textContent = titulos[vista] || 'ElectroPOS';
    if (vista === 'inventario') renderizarInventario();
    if (vista === 'clientes') renderizarClientes();
    if (vista === 'wifi') renderizarWifi();
    if (vista === 'servicios') renderizarContratos();
    if (vista === 'caja') renderizarCaja();
    if (vista === 'reportes') renderizarReportes();
    if (window.innerWidth <= 900) document.getElementById('sidebar').classList.remove('open');
    if (vista === 'pos') document.getElementById('barcode-input').focus();
}

function toggleSidebar() {
    document.getElementById('sidebar').classList.toggle('open');
}

function notificar(mensaje, tipo) {
    const elemento = document.getElementById('toast');
    elemento.textContent = mensaje;
    elemento.className = `toast ${tipo || 'success'} visible`;
    window.clearTimeout(notificar.timer);
    notificar.timer = window.setTimeout(() => elemento.classList.remove('visible'), 2800);
}

const barcodeInput = document.getElementById('barcode-input');
const mensajeScan = document.getElementById('mensaje-scan');
let scanTimer;

function procesarCodigoEscaneado(codigo) {
    if (!codigo) return;
    const producto = inventario.find(item => item.codigo === codigo);
    if (producto) {
        agregarAlCarrito(producto.codigo, producto.nombre, producto.precio, 'producto');
    } else {
        mensajeScan.textContent = `Código no encontrado: ${codigo}`;
        mensajeScan.className = 'mensaje error';
    }
}

barcodeInput.addEventListener('input', () => {
    window.clearTimeout(scanTimer);
    const codigo = barcodeInput.value.trim();
    if (codigo.length < 4) return;
    scanTimer = window.setTimeout(() => {
        if (barcodeInput.value.trim() !== codigo) return;
        barcodeInput.value = '';
        procesarCodigoEscaneado(codigo);
    }, 180);
});

barcodeInput.addEventListener('keydown', evento => {
    if (evento.key !== 'Enter') return;
    evento.preventDefault();
    const codigo = barcodeInput.value.trim();
    window.clearTimeout(scanTimer);
    barcodeInput.value = '';
    procesarCodigoEscaneado(codigo);
});

function agregarProductoEncontrado(codigo) {
    const producto = inventario.find(item => item.codigo === codigo);
    if (producto) agregarAlCarrito(producto.codigo, producto.nombre, producto.precio, 'producto');
    document.getElementById('producto-busqueda').value = '';
    delete document.getElementById('producto-busqueda').dataset.selectedId;
    document.getElementById('busqueda-resultados').classList.remove('visible');
    document.getElementById('producto-busqueda').setAttribute('aria-expanded', 'false');
    barcodeInput.focus();
}

function agregarAlCarrito(id, nombre, precio, tipo) {
    const item = carrito.find(linea => linea.id === id && linea.tipo === tipo);
    if (tipo === 'producto') {
        const producto = inventario.find(linea => linea.codigo === id);
        const cantidadEnCarrito = item ? item.cantidad : 0;
        if (!producto || cantidadEnCarrito >= producto.stock) {
            mensajeScan.textContent = producto ? `Stock disponible: ${producto.stock}` : 'Producto ya no disponible';
            mensajeScan.className = 'mensaje error';
            return;
        }
    }
    if (item) item.cantidad++;
    else carrito.push({ id, nombre, precio: Number(precio), tipo, cantidad: 1 });
    mensajeScan.textContent = `${nombre} agregado`;
    mensajeScan.className = 'mensaje success';
    renderizarCarrito();
    window.setTimeout(() => { mensajeScan.textContent = ''; }, 1800);
}

function agregarServicio(id, nombre, precio) {
    const valor = Number(precio);
    if (!Number.isFinite(valor) || valor <= 0) return notificar('Ingresa un precio de servicio válido.', 'error');
    agregarAlCarrito(id, nombre, valor, 'servicio');
    document.getElementById('adelanto-fields').hidden = !carrito.some(item => item.tipo === 'servicio');
}

const serviciosRapidos = [
    { id: 'INSTALACION', nombre: 'Instalación Eléctrica', detalle: 'Instalación', precioId: 'precio-instalacion' },
    { id: 'MANTENIMIENTO', nombre: 'Mantenimiento', detalle: 'Mantenimiento', precioId: 'precio-mantenimiento' },
    { id: 'WIFI', nombre: 'WiFi Mensual', detalle: 'WiFi mensual', precioId: 'precio-wifi' }
];

function renderizarCarrito() {
    const tbody = document.getElementById('cart-body');
    const vacio = document.getElementById('empty-cart-msg');
    const total = carrito.reduce((suma, item) => suma + item.precio * item.cantidad, 0);
    tbody.innerHTML = carrito.map((item, index) => `
        <tr>
            <td><strong>${escaparHTML(item.nombre)}</strong><small class="cart-code">${item.tipo === 'producto' ? escaparHTML(item.id) : 'Servicio'}</small></td>
            <td>${formatoBs(item.precio)}</td>
            <td><div class="quantity-control">
                <button aria-label="Restar" onclick="cambiarCantidadCarrito(${index}, ${item.cantidad - 1})">−</button>
                <input aria-label="Cantidad" type="number" min="1" value="${item.cantidad}" onchange="cambiarCantidadCarrito(${index}, this.value)">
                <button aria-label="Sumar" onclick="cambiarCantidadCarrito(${index}, ${item.cantidad + 1})">+</button>
            </div></td>
            <td><strong>${formatoBs(item.precio * item.cantidad)}</strong></td>
            <td><button class="icon-btn danger" aria-label="Eliminar" onclick="eliminarItem(${index})"><i class="fa-solid fa-trash"></i></button></td>
        </tr>`).join('');
    vacio.hidden = carrito.length > 0;
    document.getElementById('total-display').textContent = total.toFixed(2);
    document.getElementById('total-display-copy').textContent = total.toFixed(2);
    document.getElementById('cart-count').textContent = carrito.reduce((suma, item) => suma + item.cantidad, 0);
    document.getElementById('adelanto-fields').hidden = !carrito.some(item => item.tipo === 'servicio');
    actualizarSaldoPendiente();
    actualizarCambio();
}

function cambiarCantidadCarrito(index, cantidadSolicitada) {
    const item = carrito[index];
    if (!item) return;
    const cantidad = Math.floor(Number(cantidadSolicitada));
    if (!Number.isFinite(cantidad) || cantidad < 1) return eliminarItem(index);
    if (item.tipo === 'producto') {
        const producto = inventario.find(linea => linea.codigo === item.id);
        if (!producto || cantidad > producto.stock) {
            notificar(`Solo hay ${producto ? producto.stock : 0} unidades disponibles.`, 'error');
            renderizarCarrito();
            return;
        }
    }
    item.cantidad = cantidad;
    renderizarCarrito();
}

function eliminarItem(index) {
    carrito.splice(index, 1);
    renderizarCarrito();
}

function totalCarrito() {
    return carrito.reduce((suma, item) => suma + item.precio * item.cantidad, 0);
}

function finalizarVenta() {
    if (!carrito.length) return notificar('Agrega productos antes de cobrar.', 'error');
    const total = totalCarrito();
    const nombreIngresado = document.getElementById('cliente-nombre').value.trim();
    const nombreCliente = nombreIngresado || 'Cliente de mostrador';
    const whatsapp = document.getElementById('cliente-whatsapp').value.trim();
    const metodoPago = document.getElementById('metodo-pago').value;
    const tieneServicios = carrito.some(item => item.tipo === 'servicio');
    const vendeWifi = carrito.some(item => item.id === 'WIFI');
    if (vendeWifi && !nombreIngresado) return notificar('Indica el nombre del cliente para asociar la suscripción WiFi.', 'error');
    let montoPagado = total;
    let montoRecibido = null;
    let cambio = 0;

    if (tieneServicios) {
        const modalidad = document.getElementById('tipo-pago-servicio').value;
        if (modalidad !== 'completo') montoPagado = Number(document.getElementById('monto-pago-servicio').value);
        if (!Number.isFinite(montoPagado) || montoPagado <= 0 || montoPagado > total) {
            return notificar('El pago debe ser mayor a cero y no superar el total.', 'error');
        }
    }

    if (metodoPago === 'mixto') {
        const efectivo = Number(document.getElementById('monto-efectivo').value);
        const qr = Number(document.getElementById('monto-qr').value);
        if (!Number.isFinite(efectivo) || !Number.isFinite(qr) || efectivo < 0 || qr < 0 ||
            Math.abs(efectivo + qr - montoPagado) > 0.01) {
            return notificar(`Efectivo + QR debe ser igual al pago de ${formatoBs(montoPagado)}.`, 'error');
        }
    } else if (metodoPago === 'efectivo') {
        const entradaEfectivo = document.getElementById('cash-received').value.trim();
        if (entradaEfectivo) {
            montoRecibido = Number(entradaEfectivo);
            if (!Number.isFinite(montoRecibido) || montoRecibido < montoPagado) {
                return notificar(`El efectivo recibido no cubre ${formatoBs(montoPagado)}.`, 'error');
            }
            cambio = Number((montoRecibido - montoPagado).toFixed(2));
        }
    }

    const faltaStock = carrito.find(item => {
        if (item.tipo !== 'producto') return false;
        const producto = inventario.find(linea => linea.codigo === item.id);
        return !producto || producto.stock < item.cantidad;
    });
    if (faltaStock) return notificar(`Stock insuficiente para ${faltaStock.nombre}.`, 'error');

    carrito.forEach(item => {
        if (item.tipo === 'producto') inventario.find(producto => producto.codigo === item.id).stock -= item.cantidad;
    });
    caja.ingresos.push({
        fecha: new Date().toISOString(),
        hora: new Date().toLocaleTimeString(),
        concepto: `Venta ${metodoPago} - ${nombreCliente}`,
        monto: montoPagado,
        total
    });

    const clienteSeleccionado = contactos.find(contacto => contacto.id === document.getElementById('cliente-nombre').dataset.selectedId);
    let contacto = null;
    if (nombreIngresado && clienteSeleccionado) {
        clienteSeleccionado.nombre = nombreIngresado;
        if (whatsapp) clienteSeleccionado.whatsapp = whatsapp;
        contacto = clienteSeleccionado;
    } else if (nombreIngresado) {
        contacto = guardarContactoRapido(nombreIngresado, whatsapp);
    }
    const saldoPendiente = total - montoPagado;
    if (saldoPendiente > 0) {
        crearCuentaPorCobrar({
            contactoId: contacto && contacto.id,
            nombre: nombreCliente,
            whatsapp,
            concepto: carrito.filter(item => item.tipo === 'servicio').map(item => item.nombre).join(', ') || 'Venta POS',
            total,
            saldo: saldoPendiente,
            fechaVencimiento: fechaISOEnDias(0)
        });
    }
    if (vendeWifi && contacto && !wifiSuscripciones.some(suscripcion => suscripcion.contactoId === contacto.id)) {
        const cuota = carrito.filter(item => item.id === 'WIFI').reduce((suma, item) => suma + item.precio * item.cantidad, 0);
        wifiSuscripciones.push({
            id: nuevoId('wifi'), contactoId: contacto.id, cuotaMensual: cuota,
            fechaProximoPago: fechaISOEnDias(30), estado: 'activo'
        });
    }
    guardarDatos();
    imprimirRecibo('rollo', montoPagado, saldoPendiente, nombreCliente, montoRecibido, cambio);
    carrito = [];
    renderizarCarrito();
    renderizarInventario();
    document.getElementById('adelanto-fields').hidden = true;
    document.getElementById('cliente-nombre').value = '';
    delete document.getElementById('cliente-nombre').dataset.selectedId;
    document.getElementById('cliente-resultados').classList.remove('visible');
    document.getElementById('cliente-nombre').setAttribute('aria-expanded', 'false');
    document.getElementById('cliente-whatsapp').value = '';
    document.getElementById('monto-efectivo').value = '';
    document.getElementById('monto-qr').value = '';
    document.getElementById('cash-received').value = '';
    actualizarCambio();
    notificar(`Venta registrada por ${formatoBs(total)}.`);
    barcodeInput.focus();
}

function toggleMixto() {
    const metodo = document.getElementById('metodo-pago').value;
    document.getElementById('mixto-fields').hidden = metodo !== 'mixto';
    document.getElementById('cash-received-fields').hidden = metodo !== 'efectivo';
    if (metodo !== 'efectivo') document.getElementById('cash-received').value = '';
    actualizarCambio();
}

function toggleAdelanto() {
    const completo = document.getElementById('tipo-pago-servicio').value === 'completo';
    document.getElementById('monto-pago-servicio').hidden = completo;
    actualizarSaldoPendiente();
}

function actualizarSaldoPendiente() {
    const tipoPago = document.getElementById('tipo-pago-servicio');
    const indicador = document.getElementById('saldo-pendiente');
    if (!tipoPago || !indicador) return;
    if (tipoPago.value === 'completo') {
        if (indicador) indicador.textContent = '';
        actualizarCambio();
        return;
    }
    const monto = Number(document.getElementById('monto-pago-servicio').value);
    const saldo = totalCarrito() - (Number.isFinite(monto) ? monto : 0);
    indicador.textContent = saldo > 0 ? `Saldo pendiente estimado: ${formatoBs(saldo)}` : '';
    actualizarCambio();
}

function actualizarCambio() {
    const indicador = document.getElementById('cash-change');
    const entrada = document.getElementById('cash-received');
    if (!indicador || !entrada) return;
    const valor = entrada.value.trim();
    const servicioParcial = carrito.some(item => item.tipo === 'servicio') &&
        document.getElementById('tipo-pago-servicio').value !== 'completo';
    const montoEsperado = servicioParcial ? Number(document.getElementById('monto-pago-servicio').value) : totalCarrito();
    if (!valor) {
        indicador.textContent = 'Ingresa el efectivo para calcular el cambio.';
        indicador.className = 'change-line';
        return;
    }
    const recibido = Number(valor);
    if (!Number.isFinite(recibido) || recibido < montoEsperado) {
        indicador.textContent = `Falta efectivo para cubrir ${formatoBs(montoEsperado)}.`;
        indicador.className = 'change-line error';
        return;
    }
    indicador.textContent = `Cambio: ${formatoBs(recibido - montoEsperado)}`;
    indicador.className = 'change-line positive';
}

function renderizarClientes() {
    const consulta = (document.getElementById('cliente-busqueda').value || '').trim().toLocaleLowerCase();
    const visibles = contactos.filter(contacto =>
        contacto.nombre.toLocaleLowerCase().includes(consulta) || String(contacto.whatsapp || '').includes(consulta)
    );
    document.getElementById('contact-count').textContent = `${contactos.length} clientes`;
    document.getElementById('clientes-body').innerHTML = visibles.map(contacto => {
        const saldo = cuentasPorCobrar.filter(cuenta => cuenta.contactoId === contacto.id)
            .reduce((suma, cuenta) => suma + Number(cuenta.saldo || 0), 0);
        return `<tr><td><strong>${escaparHTML(contacto.nombre)}</strong><small class="cart-code">${escaparHTML(contacto.notas || '')}</small></td>
            <td>${escaparHTML(contacto.whatsapp || '—')}</td><td class="${saldo > 0 ? 'text-danger' : 'text-success'}">${formatoBs(saldo)}</td>
            <td><button class="btn-secondary small" data-quote-contact="${escaparHTML(contacto.id)}"><i class="fa-solid fa-file-signature"></i> Cotizar</button>
            <button class="icon-btn" aria-label="Imprimir estado de cuenta" data-statement-contact="${escaparHTML(contacto.id)}"><i class="fa-solid fa-print"></i></button></td></tr>`;
    }).join('');
    renderizarCuentasPorCobrar();
}

function crearCuentaPorCobrar({ contactoId, nombre, whatsapp, concepto, total, saldo, fechaVencimiento, contratoId, suscripcionId }) {
    const cuenta = {
        id: nuevoId('cta'), contactoId: contactoId || null, nombre: nombre || 'Cliente',
        whatsapp: whatsapp || '', concepto, total, saldo, fechaCreacion: new Date().toISOString(),
        fechaVencimiento: fechaVencimiento || '', contratoId: contratoId || null, suscripcionId: suscripcionId || null
    };
    cuentasPorCobrar.push(cuenta);
    return cuenta;
}

function guardarContactoRapido(nombre, whatsapp) {
    const clave = claveContacto(nombre, whatsapp);
    let contacto = contactos.find(item => claveContacto(item.nombre, item.whatsapp) === clave);
    if (!contacto) {
        contacto = { id: nuevoId('cli'), nombre, whatsapp: whatsapp || '', notas: '' };
        contactos.push(contacto);
    } else {
        contacto.nombre = nombre;
        if (whatsapp) contacto.whatsapp = whatsapp;
    }
    return contacto;
}

function crearEnlaceWhatsApp(contacto, texto) {
    if (!contacto || !contacto.whatsapp) return '';
    const telefono = String(contacto.whatsapp).replace(/\D/g, '');
    if (!telefono) return '';
    return `<a href="https://wa.me/${telefono}?text=${encodeURIComponent(texto)}" target="_blank" rel="noopener" class="btn-whatsapp"><i class="fa-brands fa-whatsapp"></i> WhatsApp</a>`;
}

function textoEstadoCuenta(contactoId) {
    const contacto = contactos.find(item => item.id === contactoId);
    if (!contacto) return '';
    const cuentas = cuentasPorCobrar.filter(cuenta => cuenta.contactoId === contactoId && Number(cuenta.saldo) > 0);
    const deuda = cuentas.reduce((suma, cuenta) => suma + Number(cuenta.saldo), 0);
    const detalleCuentas = cuentas.map(cuenta => `${cuenta.concepto}: ${formatoBs(cuenta.saldo)}`).join('; ');
    const detalleWifi = wifiSuscripciones.filter(item => item.contactoId === contactoId)
        .map(item => `WiFi: ${estadoSuscripcion(item).texto}, cuota ${formatoBs(item.cuotaMensual)}`).join('; ');
    const detalle = [detalleCuentas, detalleWifi].filter(Boolean).join('; ');
    return `Hola ${contacto.nombre}. Estado de cuenta pendiente: ${formatoBs(deuda)}.${detalle ? ` Detalle: ${detalle}.` : ''} Comuníquese para coordinar su pago.`;
}

function renderizarCuentasPorCobrar() {
    const cuentas = cuentasPorCobrar.filter(cuenta => Number(cuenta.saldo) > 0)
        .sort((a, b) => String(a.fechaVencimiento || '').localeCompare(String(b.fechaVencimiento || '')));
    document.getElementById('accounts-body').innerHTML = cuentas.map(cuenta => {
        const contacto = contactos.find(item => item.id === cuenta.contactoId) || cuenta;
        return `<tr><td><strong>${escaparHTML(contacto.nombre || cuenta.nombre)}</strong><small class="cart-code">${escaparHTML(cuenta.concepto)}</small></td>
            <td>${escaparHTML(cuenta.fechaVencimiento || '—')}</td><td class="text-danger">${formatoBs(cuenta.saldo)}</td>
            <td><button class="btn-secondary small" data-collect-account="${escaparHTML(cuenta.id)}">Registrar pago</button>
            <button class="icon-btn" aria-label="Imprimir estado de cuenta" data-statement-contact="${escaparHTML(cuenta.contactoId || '')}"><i class="fa-solid fa-print"></i></button>
            ${crearEnlaceWhatsApp(contacto, textoEstadoCuenta(contacto.id))}</td></tr>`;
    }).join('');
}

function registrarCobroCuenta(id) {
    const cuenta = cuentasPorCobrar.find(item => item.id === id);
    if (!cuenta) return;
    const entrada = prompt(`Saldo de ${cuenta.concepto}: ${formatoBs(cuenta.saldo)}. Monto recibido:`);
    if (entrada === null) return;
    const monto = Number(entrada);
    if (!Number.isFinite(monto) || monto <= 0 || monto > cuenta.saldo) return alert('Ingresa un monto válido que no supere el saldo pendiente.');
    cuenta.saldo = Number((cuenta.saldo - monto).toFixed(2));
    const contacto = contactos.find(item => item.id === cuenta.contactoId);
    caja.ingresos.push({ fecha: new Date().toISOString(), hora: new Date().toLocaleTimeString(), concepto: `Abono · ${contacto ? contacto.nombre : cuenta.nombre} · ${cuenta.concepto}`, monto });
    if (cuenta.contratoId) {
        const contrato = contratos.find(item => item.id === cuenta.contratoId);
        if (contrato) {
            contrato.adelanto = Number(contrato.adelanto || 0) + monto;
            contrato.saldo = cuenta.saldo;
        }
    }
    guardarDatos();
    renderizarClientes();
    renderizarCaja();
    renderizarContratos();
    renderizarWifi();
}

document.getElementById('clientes-body').addEventListener('click', evento => {
    const cotizar = evento.target.closest('[data-quote-contact]');
    const estado = evento.target.closest('[data-statement-contact]');
    if (cotizar) abrirModalContrato(cotizar.dataset.quoteContact);
    else if (estado) imprimirEstadoCuenta(estado.dataset.statementContact);
});

document.getElementById('accounts-body').addEventListener('click', evento => {
    const cobrar = evento.target.closest('[data-collect-account]');
    const estado = evento.target.closest('[data-statement-contact]');
    if (cobrar) registrarCobroCuenta(cobrar.dataset.collectAccount);
    else if (estado) imprimirEstadoCuenta(estado.dataset.statementContact);
});

function establecerSeleccion(inputId, resultsId, value, label) {
    const input = document.getElementById(inputId);
    input.value = label || '';
    if (value) input.dataset.selectedId = value;
    else delete input.dataset.selectedId;
    input.setAttribute('aria-expanded', 'false');
    document.getElementById(resultsId).classList.remove('visible');
}

function abrirModalContacto(destino) {
    destinoClienteModal = destino || '';
    document.getElementById('contact-form').reset();
    document.getElementById('contact-modal').showModal();
    document.getElementById('contact-name').focus();
}

document.getElementById('contact-form').addEventListener('submit', evento => {
    evento.preventDefault();
    const nombre = document.getElementById('contact-name').value.trim();
    const whatsapp = document.getElementById('contact-phone').value.trim();
    const contacto = guardarContactoRapido(nombre, whatsapp);
    contacto.notas = document.getElementById('contact-notes').value.trim();
    guardarDatos();
    cerrarModal('contact-modal');
    renderizarClientes();
    if (destinoClienteModal === 'subscription') {
        establecerSeleccion('subscription-contact', 'subscription-contact-results', contacto.id, contacto.nombre);
    } else if (destinoClienteModal === 'contract') {
        establecerSeleccion('contract-contact', 'contract-contact-results', contacto.id, contacto.nombre);
    }
    destinoClienteModal = '';
    notificar('Cliente guardado.');
});

function addMonths(fechaISO, cantidad) {
    const [year, month, day] = fechaISO.split('-').map(Number);
    const fecha = new Date(year, month - 1, 1, 12);
    fecha.setMonth(fecha.getMonth() + cantidad);
    const ultimoDia = new Date(fecha.getFullYear(), fecha.getMonth() + 1, 0).getDate();
    fecha.setDate(Math.min(day, ultimoDia));
    return `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}-${String(fecha.getDate()).padStart(2, '0')}`;
}

function formatoFecha(fechaISO) {
    if (!fechaISO) return '—';
    const [year, month, day] = fechaISO.split('-').map(Number);
    return new Date(year, month - 1, day, 12).toLocaleDateString('es-BO');
}

function mesesVencidos(fechaISO) {
    if (!fechaISO) return 0;
    const [year, month, day] = fechaISO.split('-').map(Number);
    const hoy = new Date();
    const fecha = new Date(year, month - 1, day, 12);
    if (hoy < fecha) return 0;
    let meses = (hoy.getFullYear() - fecha.getFullYear()) * 12 + hoy.getMonth() - fecha.getMonth();
    if (hoy.getDate() < fecha.getDate()) meses--;
    return Math.max(0, meses);
}

function generarFacturasWifi() {
    const hoy = fechaISOEnDias(0);
    let actualizado = false;
    wifiSuscripciones.forEach(suscripcion => {
        if (!suscripcion.fechaProximoPago) suscripcion.fechaProximoPago = fechaISOEnDias(30);
        let intentos = 0;
        while (suscripcion.fechaProximoPago <= hoy && intentos < 120) {
            const vencimiento = suscripcion.fechaProximoPago;
            const existe = cuentasPorCobrar.some(cuenta => cuenta.suscripcionId === suscripcion.id && cuenta.fechaVencimiento === vencimiento);
            if (!existe) {
                const contacto = contactos.find(item => item.id === suscripcion.contactoId);
                crearCuentaPorCobrar({
                    contactoId: suscripcion.contactoId,
                    nombre: contacto ? contacto.nombre : 'Cliente WiFi',
                    whatsapp: contacto ? contacto.whatsapp : '',
                    concepto: `WiFi · cuota ${formatoFecha(vencimiento)}`,
                    total: suscripcion.cuotaMensual,
                    saldo: suscripcion.cuotaMensual,
                    fechaVencimiento: vencimiento,
                    suscripcionId: suscripcion.id
                });
            }
            suscripcion.fechaProximoPago = addMonths(vencimiento, 1);
            actualizado = true;
            intentos++;
        }
    });
    if (actualizado) guardarDatos();
    return actualizado;
}

function estadoSuscripcion(suscripcion) {
    const cuentas = cuentasPorCobrar.filter(cuenta => cuenta.suscripcionId === suscripcion.id && Number(cuenta.saldo) > 0);
    if (!cuentas.length) return { texto: 'Activo', clase: 'wifi-active', cortar: false, meses: 0 };
    const meses = Math.max(...cuentas.map(cuenta => mesesVencidos(cuenta.fechaVencimiento)));
    if (meses >= 1) return { texto: 'Cortar servicio', clase: 'wifi-danger', cortar: true, meses };
    return { texto: 'Pago vencido', clase: 'wifi-warning', cortar: false, meses: 1 };
}

let cortesWifiPrevios = 0;
function actualizarKpiWifi(notificarNuevos) {
    const cantidad = wifiSuscripciones.filter(item => estadoSuscripcion(item).cortar).length;
    document.getElementById('kpi-wifi-cut').textContent = cantidad;
    if (notificarNuevos && cantidad > cortesWifiPrevios) {
        notificar(`${cantidad} suscripción(es) llevan un mes vencidas o más; revisar corte de servicio.`, 'error');
    }
    cortesWifiPrevios = cantidad;
    return cantidad;
}

function abrirModalSuscripcion(contactoId) {
    document.getElementById('subscription-form').reset();
    delete document.getElementById('subscription-contact').dataset.selectedId;
    const contacto = contactos.find(item => item.id === contactoId);
    establecerSeleccion('subscription-contact', 'subscription-contact-results', contacto ? contacto.id : '', contacto ? contacto.nombre : '');
    document.getElementById('subscription-due').value = fechaISOEnDias(30);
    document.getElementById('subscription-modal').showModal();
}

document.getElementById('subscription-form').addEventListener('submit', evento => {
    evento.preventDefault();
    const contactoId = document.getElementById('subscription-contact').dataset.selectedId;
    const contacto = contactos.find(item => item.id === contactoId);
    const cuotaMensual = Number(document.getElementById('subscription-fee').value);
    const fechaProximoPago = document.getElementById('subscription-due').value;
    if (!contacto || !Number.isFinite(cuotaMensual) || cuotaMensual <= 0 || !fechaProximoPago) {
        return notificar('Selecciona un cliente e ingresa una cuota y vencimiento válidos.', 'error');
    }
    if (wifiSuscripciones.some(item => item.contactoId === contactoId)) {
        return notificar('Este cliente ya tiene una suscripción WiFi registrada.', 'error');
    }
    wifiSuscripciones.push({ id: nuevoId('wifi'), contactoId, cuotaMensual, fechaProximoPago, estado: 'activo' });
    guardarDatos();
    cerrarModal('subscription-modal');
    renderizarWifi();
    notificar('Suscripción WiFi creada.');
});

function registrarCobroWifi(id) {
    const suscripcion = wifiSuscripciones.find(item => item.id === id);
    if (!suscripcion) return;
    const cuentas = cuentasPorCobrar.filter(cuenta => cuenta.suscripcionId === id && Number(cuenta.saldo) > 0)
        .sort((a, b) => a.fechaVencimiento.localeCompare(b.fechaVencimiento));
    const saldoTotal = cuentas.reduce((suma, cuenta) => suma + Number(cuenta.saldo), 0);
    if (!saldoTotal) return notificar('No hay cuotas vencidas para cobrar.', 'error');
    const entrada = prompt(`Saldo WiFi pendiente: ${formatoBs(saldoTotal)}. Monto recibido:`, saldoTotal.toFixed(2));
    if (entrada === null) return;
    const monto = Number(entrada);
    if (!Number.isFinite(monto) || monto <= 0 || monto > saldoTotal) return alert('Ingresa un monto válido que no supere la deuda.');
    let restante = monto;
    cuentas.forEach(cuenta => {
        if (restante <= 0) return;
        const abono = Math.min(Number(cuenta.saldo), restante);
        cuenta.saldo = Number((cuenta.saldo - abono).toFixed(2));
        restante = Number((restante - abono).toFixed(2));
    });
    const contacto = contactos.find(item => item.id === suscripcion.contactoId);
    caja.ingresos.push({ fecha: new Date().toISOString(), hora: new Date().toLocaleTimeString(), concepto: `Pago WiFi · ${contacto ? contacto.nombre : 'Cliente'}`, monto });
    guardarDatos();
    renderizarWifi();
    renderizarClientes();
    renderizarCaja();
}

function renderizarWifi() {
    generarFacturasWifi();
    const consulta = (document.getElementById('wifi-busqueda').value || '').trim().toLocaleLowerCase();
    const visibles = wifiSuscripciones.filter(suscripcion => {
        const contacto = contactos.find(item => item.id === suscripcion.contactoId);
        return `${contacto ? contacto.nombre : ''} ${contacto ? contacto.whatsapp : ''}`.toLocaleLowerCase().includes(consulta);
    });
    actualizarKpiWifi(false);
    const cortadas = visibles.filter(suscripcion => estadoSuscripcion(suscripcion).cortar);
    document.getElementById('wifi-count').textContent = `${wifiSuscripciones.length} suscripciones`;
    document.getElementById('wifi-alerts').innerHTML = cortadas.length
        ? `<div class="alert-box danger-alert"><i class="fa-solid fa-triangle-exclamation"></i><span><strong>${cortadas.length} suscripciones con una cuota impaga hace un mes o más</strong><small>Revisar y suspender el servicio hasta regularizar el saldo.</small></span></div>`
        : '';
    document.getElementById('wifi-body').innerHTML = visibles.map(suscripcion => {
        const contacto = contactos.find(item => item.id === suscripcion.contactoId) || { nombre: 'Cliente', whatsapp: '' };
        const cuentas = cuentasPorCobrar.filter(cuenta => cuenta.suscripcionId === suscripcion.id && Number(cuenta.saldo) > 0);
        const deuda = cuentas.reduce((suma, cuenta) => suma + Number(cuenta.saldo), 0);
        const estado = estadoSuscripcion(suscripcion);
        const texto = textoEstadoCuenta(contacto.id);
        return `<tr><td><strong>${escaparHTML(contacto.nombre)}</strong><small class="cart-code">${escaparHTML(contacto.whatsapp || 'Sin WhatsApp')}</small></td>
            <td>${formatoBs(suscripcion.cuotaMensual)}</td><td>${formatoFecha(suscripcion.fechaProximoPago)}</td>
            <td class="${deuda > 0 ? 'text-danger' : ''}">${deuda > 0 ? `${cuentas.length} cuota(s) · ${formatoBs(deuda)}` : '0'}</td>
            <td><span class="${estado.clase}">${estado.texto}</span></td>
            <td class="row-actions"><button class="btn-secondary small" data-wifi-collect="${escaparHTML(suscripcion.id)}">Cobrar</button>
            <button class="icon-btn" aria-label="Imprimir cuenta WiFi" data-wifi-statement="${escaparHTML(contacto.id)}"><i class="fa-solid fa-print"></i></button>
            ${crearEnlaceWhatsApp(contacto, texto)}</td></tr>`;
    }).join('');
}

document.getElementById('wifi-body').addEventListener('click', evento => {
    const cobrar = evento.target.closest('[data-wifi-collect]');
    const estado = evento.target.closest('[data-wifi-statement]');
    if (cobrar) registrarCobroWifi(cobrar.dataset.wifiCollect);
    else if (estado) imprimirEstadoCuenta(estado.dataset.wifiStatement);
});

function abrirModalContrato(contactoId) {
    document.getElementById('contract-form').reset();
    materialesTemporales = [];
    ['contract-contact', 'contract-product', 'contract-type'].forEach(id => {
        delete document.getElementById(id).dataset.selectedId;
        delete document.getElementById(id).dataset.selectedValue;
    });
    const contacto = contactos.find(item => item.id === contactoId);
    establecerSeleccion('contract-contact', 'contract-contact-results', contacto ? contacto.id : '', contacto ? contacto.nombre : '');
    const tipoServicio = document.getElementById('contract-type');
    tipoServicio.value = 'Instalación eléctrica';
    tipoServicio.dataset.selectedValue = tipoServicio.value;
    document.getElementById('contract-labor').value = '0';
    document.getElementById('contract-advance').value = '0';
    renderizarMaterialesTemporales();
    actualizarTotalesContrato();
    document.getElementById('contract-modal').showModal();
}

function agregarMaterialContrato() {
    const inputProducto = document.getElementById('contract-product');
    const codigo = inputProducto.dataset.selectedId;
    const cantidad = Number(document.getElementById('contract-quantity').value);
    const producto = inventario.find(item => item.codigo === codigo);
    if (!producto || !Number.isInteger(cantidad) || cantidad < 1) return notificar('Selecciona un producto y una cantidad válida.', 'error');
    const existente = materialesTemporales.find(item => item.codigo === codigo);
    if (existente) existente.cantidad += cantidad;
    else materialesTemporales.push({
        codigo: producto.codigo, nombre: producto.nombre, precio: Number(producto.precio),
        precioCompra: producto.precioCompra == null ? null : Number(producto.precioCompra), cantidad
    });
    inputProducto.value = '';
    delete inputProducto.dataset.selectedId;
    document.getElementById('contract-quantity').value = '1';
    renderizarMaterialesTemporales();
    actualizarTotalesContrato();
}

function renderizarMaterialesTemporales() {
    const contenedor = document.getElementById('contract-items');
    contenedor.innerHTML = materialesTemporales.length ? materialesTemporales.map((item, index) => `
        <div class="contract-item"><span><strong>${escaparHTML(item.nombre)}</strong><small>${item.cantidad} × ${formatoBs(item.precio)}</small></span>
        <strong>${formatoBs(item.cantidad * item.precio)}</strong><button type="button" class="icon-btn danger" aria-label="Quitar material" data-remove-material="${index}"><i class="fa-solid fa-xmark"></i></button></div>`).join('')
        : '<p class="muted">Aún no agregas materiales.</p>';
}

document.getElementById('contract-items').addEventListener('click', evento => {
    const boton = evento.target.closest('[data-remove-material]');
    if (!boton) return;
    materialesTemporales.splice(Number(boton.dataset.removeMaterial), 1);
    renderizarMaterialesTemporales();
    actualizarTotalesContrato();
});

function calcularTotalContrato() {
    const materiales = materialesTemporales.reduce((suma, item) => suma + item.cantidad * item.precio, 0);
    const manoObra = Number(document.getElementById('contract-labor').value) || 0;
    return Number((materiales + manoObra).toFixed(2));
}

function actualizarTotalesContrato() {
    const total = calcularTotalContrato();
    const adelanto = Number(document.getElementById('contract-advance').value) || 0;
    document.getElementById('contract-total').textContent = total.toFixed(2);
    document.getElementById('contract-balance').textContent = Math.max(0, total - adelanto).toFixed(2);
}

document.getElementById('contract-labor').addEventListener('input', actualizarTotalesContrato);
document.getElementById('contract-advance').addEventListener('input', actualizarTotalesContrato);

document.getElementById('contract-form').addEventListener('submit', evento => {
    evento.preventDefault();
    const contacto = contactos.find(item => item.id === document.getElementById('contract-contact').dataset.selectedId);
    const titulo = document.getElementById('contract-title').value.trim();
    const tipoServicio = document.getElementById('contract-type').dataset.selectedValue;
    const manoObra = Number(document.getElementById('contract-labor').value);
    const adelanto = Number(document.getElementById('contract-advance').value);
    const total = calcularTotalContrato();
    if (!contacto || !tipoServicio) return notificar('Selecciona un cliente y un tipo de servicio de la lista.', 'error');
    if (!titulo || !Number.isFinite(manoObra) || manoObra < 0 ||
        !Number.isFinite(adelanto) || adelanto < 0 || adelanto > total || total <= 0) {
        return notificar('Revisa el cliente, los costos y el adelanto; este no puede superar el total.', 'error');
    }

    const contrato = {
        id: nuevoId('srv'), contactoId: contacto.id,
        tipo: tipoServicio, titulo,
        materiales: materialesTemporales.map(item => ({ ...item })),
        manoObra, total, adelanto, saldo: Number((total - adelanto).toFixed(2)),
        estado: 'Cotizada', fecha: new Date().toISOString(), materialesDescontados: false
    };
    if (adelanto > 0) {
        caja.ingresos.push({
            fecha: new Date().toISOString(), hora: new Date().toLocaleTimeString(),
            concepto: `Adelanto · ${contacto.nombre} · ${titulo}`, monto: adelanto
        });
    }
    if (contrato.saldo > 0) {
        const cuenta = crearCuentaPorCobrar({
            contactoId: contacto.id, nombre: contacto.nombre, whatsapp: contacto.whatsapp,
            concepto: titulo, total, saldo: contrato.saldo, fechaVencimiento: fechaISOEnDias(0),
            contratoId: contrato.id
        });
        contrato.cuentaId = cuenta.id;
    }
    contratos.push(contrato);
    guardarDatos();
    cerrarModal('contract-modal');
    renderizarContratos();
    renderizarClientes();
    renderizarCaja();
    notificar('Cotización y cuenta del cliente registradas.');
});

function aprobarContrato(id) {
    const contrato = contratos.find(item => item.id === id);
    if (!contrato || contrato.materialesDescontados) return;
    const faltante = contrato.materiales.find(item => {
        const producto = inventario.find(actual => actual.codigo === item.codigo);
        return !producto || producto.stock < item.cantidad;
    });
    if (faltante) return notificar(`No hay stock suficiente de ${faltante.nombre}; actualiza el inventario antes de aprobar.`, 'error');
    contrato.materiales.forEach(item => {
        const producto = inventario.find(actual => actual.codigo === item.codigo);
        if (producto) producto.stock -= item.cantidad;
    });
    contrato.materialesDescontados = true;
    contrato.estado = 'En ejecución';
    guardarDatos();
    renderizarContratos();
    renderizarInventario();
}

function renderizarContratos() {
    const consulta = (document.getElementById('servicio-busqueda').value || '').trim().toLocaleLowerCase();
    const visibles = contratos.filter(contrato => {
        const contacto = contactos.find(item => item.id === contrato.contactoId);
        return `${contacto ? contacto.nombre : ''} ${contrato.titulo} ${contrato.tipo}`.toLocaleLowerCase().includes(consulta);
    });
    document.getElementById('contract-count').textContent = `${contratos.length} servicios`;
    document.getElementById('services-body').innerHTML = visibles.map(contrato => {
        const contacto = contactos.find(item => item.id === contrato.contactoId) || { nombre: 'Cliente' };
        const materiales = contrato.materiales.reduce((suma, item) => suma + item.cantidad, 0);
        return `<tr><td><strong>${escaparHTML(contacto.nombre)}</strong><small class="cart-code">${escaparHTML(contrato.tipo)} · ${escaparHTML(contrato.titulo)}</small></td>
            <td>${materiales} producto(s)</td><td>${formatoBs(contrato.total)}</td><td>${formatoBs(contrato.adelanto)}</td>
            <td class="${contrato.saldo > 0 ? 'text-danger' : 'text-success'}">${formatoBs(contrato.saldo)}</td>
            <td><span class="service-status">${escaparHTML(contrato.estado)}</span></td>
            <td class="row-actions">${!contrato.materialesDescontados ? `<button class="btn-secondary small" data-approve-contract="${escaparHTML(contrato.id)}">Aprobar trabajo</button>` : ''}
            ${contrato.saldo > 0 ? `<button class="btn-link" data-contract-collect="${escaparHTML(contrato.cuentaId || '')}">Cobrar saldo</button>` : ''}
            <button class="icon-btn" aria-label="Imprimir cotización" data-print-contract="${escaparHTML(contrato.id)}"><i class="fa-solid fa-print"></i></button></td></tr>`;
    }).join('');
}

document.getElementById('services-body').addEventListener('click', evento => {
    const aprobar = evento.target.closest('[data-approve-contract]');
    const cobrar = evento.target.closest('[data-contract-collect]');
    const imprimir = evento.target.closest('[data-print-contract]');
    if (aprobar) aprobarContrato(aprobar.dataset.approveContract);
    else if (cobrar && cobrar.dataset.contractCollect) registrarCobroCuenta(cobrar.dataset.contractCollect);
    else if (imprimir) imprimirCotizacion(imprimir.dataset.printContract);
});

function renderizarInventario() {
    const consulta = document.getElementById('inventario-busqueda').value.trim().toLocaleLowerCase();
    const productos = inventario.filter(producto =>
        producto.nombre.toLocaleLowerCase().includes(consulta) || producto.codigo.toLocaleLowerCase().includes(consulta)
    );
    const bajoStock = inventario.filter(producto => producto.stock <= (Number(producto.stockMinimo) || 0));
    const alertas = document.getElementById('alertas-stock');
    alertas.innerHTML = bajoStock.length
        ? `<div class="alert-box"><i class="fa-solid fa-triangle-exclamation"></i><span><strong>${bajoStock.length} productos requieren reposición</strong><small>${bajoStock.slice(0, 3).map(p => `${escaparHTML(p.nombre)} (${p.stock})`).join(' · ')}</small></span></div>`
        : '';
    const costosFaltantes = inventario.filter(producto => producto.precioCompra == null).length;
    document.getElementById('inventory-import-note').innerHTML = inventario.some(producto => producto.filaExcel)
        ? `<i class="fa-solid fa-circle-info"></i> Catálogo importado desde RODRIGO.xlsx. Las existencias empiezan en 0 porque el archivo no incluye cantidades. ${costosFaltantes} productos no tienen costo de compra registrado.`
        : '';
    document.getElementById('inventory-body').innerHTML = productos.map(producto => `
        <tr>
            <td><span class="code-chip">${escaparHTML(producto.codigo)}</span></td>
            <td><strong>${escaparHTML(producto.nombre)}</strong></td>
            <td>${producto.precioCompra == null ? '<span class="muted">No registrado</span>' : formatoBs(producto.precioCompra)}</td>
            <td>${formatoBs(producto.precio)}</td>
            <td>${producto.precioCompra == null ? '—' : formatoBs(producto.precio - producto.precioCompra)}</td>
            <td><span class="stock-pill ${producto.stock <= (Number(producto.stockMinimo) || 0) ? 'low' : ''}">${producto.stock} unidades</span></td>
            <td class="row-actions">
                <button class="btn-secondary small" data-label-code="${escaparHTML(producto.codigo)}"><i class="fa-solid fa-print"></i> Etiquetas</button>
                <button class="icon-btn" aria-label="Editar producto" data-edit-code="${escaparHTML(producto.codigo)}"><i class="fa-solid fa-pen"></i></button>
            </td>
        </tr>`).join('');
    document.getElementById('inventory-count').textContent = consulta ? `${productos.length} de ${inventario.length} productos` : `${inventario.length} productos`;
    document.getElementById('kpi-products').textContent = inventario.length;
    document.getElementById('kpi-low-stock').textContent = bajoStock.length;
}

document.getElementById('inventory-body').addEventListener('click', evento => {
    const etiqueta = evento.target.closest('[data-label-code]');
    const edicion = evento.target.closest('[data-edit-code]');
    if (etiqueta) abrirModalEtiquetas(etiqueta.dataset.labelCode);
    else if (edicion) abrirModalProducto(edicion.dataset.editCode);
});

function calcularEAN13(base) {
    const suma = base.split('').reduce((acumulado, digito, indice) =>
        acumulado + Number(digito) * (indice % 2 === 0 ? 1 : 3), 0);
    return `${base}${(10 - suma % 10) % 10}`;
}

function generarCodigoInterno() {
    let secuencia = Number(String(Date.now()).slice(-9));
    let codigo;
    do {
        const base = `200${String(secuencia++).slice(-9).padStart(9, '0')}`;
        codigo = calcularEAN13(base);
    } while (inventario.some(producto => producto.codigo === codigo));
    return codigo;
}

function abrirModalProducto(codigo) {
    productoEditando = codigo ? inventario.find(producto => producto.codigo === codigo) : null;
    const formulario = document.getElementById('product-form');
    formulario.reset();
    document.getElementById('product-modal-title').textContent = productoEditando ? 'Editar producto' : 'Nuevo producto';
    document.getElementById('product-code').value = productoEditando ? productoEditando.codigo : generarCodigoInterno();
    document.getElementById('product-code').readOnly = Boolean(productoEditando);
    document.getElementById('generate-code-btn').hidden = Boolean(productoEditando);
    document.getElementById('product-name').value = productoEditando ? productoEditando.nombre : '';
    document.getElementById('product-cost').value = productoEditando && productoEditando.precioCompra != null ? productoEditando.precioCompra : '';
    document.getElementById('product-price').value = productoEditando ? productoEditando.precio : '';
    document.getElementById('product-stock').value = productoEditando ? productoEditando.stock : 0;
    document.getElementById('product-min-stock').value = productoEditando
        ? (productoEditando.stockMinimo == null ? 10 : productoEditando.stockMinimo)
        : 10;
    document.getElementById('product-modal').showModal();
    document.getElementById('product-name').focus();
}

function cerrarModal(id) {
    document.getElementById(id).close();
}

document.getElementById('generate-code-btn').addEventListener('click', () => {
    document.getElementById('product-code').value = generarCodigoInterno();
});

document.getElementById('product-form').addEventListener('submit', evento => {
    evento.preventDefault();
    const codigo = document.getElementById('product-code').value.trim();
    const nombre = document.getElementById('product-name').value.trim();
    const costoInput = document.getElementById('product-cost').value.trim();
    const precioCompra = costoInput === '' ? null : Number(costoInput);
    const precio = Number(document.getElementById('product-price').value);
    const stock = Number(document.getElementById('product-stock').value);
    const stockMinimo = Number(document.getElementById('product-min-stock').value);
    if (!codigo || !nombre || !Number.isFinite(precio) || precio < 0 ||
        (precioCompra !== null && (!Number.isFinite(precioCompra) || precioCompra < 0)) ||
        !Number.isInteger(stock) || stock < 0 || !Number.isInteger(stockMinimo) || stockMinimo < 0) {
        return notificar('Revisa el código, precio y cantidades ingresadas.', 'error');
    }
    if (!productoEditando && inventario.some(producto => producto.codigo === codigo)) {
        return notificar('Ese código ya pertenece a otro producto.', 'error');
    }
    const producto = { ...(productoEditando || {}), codigo, nombre, precioCompra, precio, stock, stockMinimo };
    if (productoEditando) {
        inventario = inventario.map(item => item.codigo === productoEditando.codigo ? producto : item);
    } else {
        inventario.push(producto);
    }
    guardarDatos();
    cerrarModal('product-modal');
    renderizarInventario();
    notificar(productoEditando ? 'Producto actualizado.' : 'Producto creado.');
    productoEditando = null;
});

function abrirModalEtiquetas(codigo) {
    const producto = inventario.find(item => item.codigo === codigo);
    if (!producto) return notificar('No se encontró el producto.', 'error');
    document.getElementById('label-product-name').textContent = producto.nombre;
    document.getElementById('label-product-code').textContent = producto.codigo;
    document.getElementById('label-quantity').value = producto.stock;
    document.getElementById('label-type').value = 'barcode';
    document.getElementById('label-modal').showModal();
}

document.getElementById('label-form').addEventListener('submit', async evento => {
    evento.preventDefault();
    const codigo = document.getElementById('label-product-code').textContent;
    const producto = inventario.find(item => item.codigo === codigo);
    const cantidad = Number(document.getElementById('label-quantity').value);
    if (!producto || !Number.isInteger(cantidad) || cantidad < 1) return notificar('Indica una cantidad válida de etiquetas.', 'error');
    try {
        await imprimirEtiquetas(producto, cantidad, document.getElementById('label-type').value);
        cerrarModal('label-modal');
    } catch (error) {
        console.error('No se pudieron generar las etiquetas.', error);
        notificar('No se pudieron generar las etiquetas. Verifica tu conexión y vuelve a intentar.', 'error');
    }
});

function renderizarCaja() {
    const ingresosTotal = caja.ingresos.reduce((suma, movimiento) => suma + Number(movimiento.monto || 0), 0);
    const egresosTotal = caja.egresos.reduce((suma, movimiento) => suma + Number(movimiento.monto || 0), 0);
    document.getElementById('caja-ingresos').textContent = ingresosTotal.toFixed(2);
    document.getElementById('caja-egresos').textContent = egresosTotal.toFixed(2);
    document.getElementById('caja-saldo').textContent = (ingresosTotal - egresosTotal).toFixed(2);
    const movimientos = [
        ...caja.ingresos.map(movimiento => ({ ...movimiento, tipo: 'Ingreso' })),
        ...caja.egresos.map(movimiento => ({ ...movimiento, tipo: 'Egreso' }))
    ].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));
    document.getElementById('caja-body').innerHTML = movimientos.map(movimiento => `
        <tr><td>${escaparHTML(movimiento.hora)}</td><td>${escaparHTML(movimiento.concepto)}</td>
        <td class="${movimiento.tipo === 'Ingreso' ? 'text-success' : 'text-danger'}">${movimiento.tipo}</td>
        <td>${formatoBs(movimiento.monto)}</td></tr>`).join('');
}

function registrarEgreso() {
    const concepto = prompt('Concepto del egreso:');
    if (concepto === null || !concepto.trim()) return;
    const entrada = prompt('Monto en Bs.:');
    if (entrada === null) return;
    const monto = Number(entrada);
    if (!Number.isFinite(monto) || monto <= 0) return alert('Ingresa un monto mayor a cero.');
    caja.egresos.push({ fecha: new Date().toISOString(), hora: new Date().toLocaleTimeString(), concepto: concepto.trim(), monto });
    guardarDatos();
    renderizarCaja();
}

function renderizarReportes() {
    const ingresos = caja.ingresos.reduce((suma, movimiento) => suma + movimiento.monto, 0);
    const egresos = caja.egresos.reduce((suma, movimiento) => suma + movimiento.monto, 0);
    const movimientos = [
        ...caja.ingresos.map(movimiento => ({ ...movimiento, tipo: 'Ingreso' })),
        ...caja.egresos.map(movimiento => ({ ...movimiento, tipo: 'Egreso' }))
    ].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));
    document.getElementById('reporte-content').innerHTML = `
        <div class="report-stats">
            <div><small>Ingresos registrados</small><strong>${formatoBs(ingresos)}</strong></div>
            <div><small>Egresos registrados</small><strong class="text-danger">${formatoBs(egresos)}</strong></div>
            <div><small>Balance neto</small><strong>${formatoBs(ingresos - egresos)}</strong></div>
        </div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>Hora</th><th>Concepto</th><th>Tipo</th><th>Monto</th></tr></thead>
        <tbody>${movimientos.map(movimiento => `<tr><td>${escaparHTML(movimiento.hora)}</td><td>${escaparHTML(movimiento.concepto)}</td><td>${movimiento.tipo}</td><td>${formatoBs(movimiento.monto)}</td></tr>`).join('')}</tbody></table></div>`;
}

document.getElementById('inventario-busqueda').addEventListener('input', renderizarInventario);
document.getElementById('monto-pago-servicio').addEventListener('input', actualizarSaldoPendiente);
document.getElementById('cash-received').addEventListener('input', actualizarCambio);
document.getElementById('cliente-busqueda').addEventListener('input', renderizarClientes);
document.getElementById('cliente-nombre').addEventListener('change', evento => {
    const cliente = contactos.find(contacto => contacto.nombre.toLocaleLowerCase() === evento.target.value.trim().toLocaleLowerCase());
    if (cliente && cliente.whatsapp && !document.getElementById('cliente-whatsapp').value) {
        document.getElementById('cliente-whatsapp').value = cliente.whatsapp;
    }
});
document.getElementById('wifi-busqueda').addEventListener('input', renderizarWifi);
document.getElementById('servicio-busqueda').addEventListener('input', renderizarContratos);
document.getElementById('label-type').addEventListener('change', evento => {
    document.getElementById('label-type-help').textContent = evento.target.value === 'barcode'
        ? 'Código de barras Code 128: ideal para lectores de caja.'
        : 'Código QR con el identificador que lee el POS.';
});

function opcionesContactos() {
    return contactos.slice().sort((a, b) => a.nombre.localeCompare(b.nombre)).map(contacto => {
        const saldo = cuentasPorCobrar.filter(cuenta => cuenta.contactoId === contacto.id)
            .reduce((suma, cuenta) => suma + Number(cuenta.saldo || 0), 0);
        const detalle = [contacto.whatsapp ? `WhatsApp ${contacto.whatsapp}` : '', saldo > 0 ? `Saldo ${formatoBs(saldo)}` : 'Cliente registrado']
            .filter(Boolean).join(' · ');
        return { valor: contacto.id, nombre: contacto.nombre, detalle, busqueda: `${contacto.nombre} ${contacto.whatsapp || ''}` };
    });
}

crearBuscadorSeleccion({
    inputId: 'cliente-nombre',
    resultsId: 'cliente-resultados',
    opciones: opcionesContactos,
    onInput: () => { document.getElementById('cliente-whatsapp').value = ''; },
    onSelect: opcion => {
        const contacto = contactos.find(item => item.id === opcion.valor);
        if (contacto) document.getElementById('cliente-whatsapp').value = contacto.whatsapp || '';
    }
});

crearBuscadorSeleccion({
    inputId: 'producto-busqueda',
    resultsId: 'busqueda-resultados',
    opciones: () => inventario.slice().sort((a, b) => a.nombre.localeCompare(b.nombre)).map(producto => ({
        valor: producto.codigo,
        nombre: producto.nombre,
        detalle: `${producto.codigo} · ${producto.stock} disponibles`,
        extra: formatoBs(producto.precio),
        busqueda: `${producto.nombre} ${producto.codigo}`
    })),
    onSelect: producto => agregarProductoEncontrado(producto.valor),
    onEnterWithoutSelection: consulta => {
        const producto = inventario.find(item => item.codigo.toLocaleLowerCase() === consulta.toLocaleLowerCase());
        if (!producto) return false;
        agregarProductoEncontrado(producto.codigo);
        return true;
    },
    clearOnSelect: true
});

crearBuscadorSeleccion({
    inputId: 'servicio-rapido-busqueda',
    resultsId: 'servicio-rapido-resultados',
    opciones: () => serviciosRapidos.map(servicio => ({
        valor: servicio.id,
        nombre: servicio.nombre,
        detalle: servicio.detalle,
        extra: formatoBs(document.getElementById(servicio.precioId).value),
        busqueda: `${servicio.nombre} ${servicio.detalle}`
    })),
    onSelect: opcion => {
        const servicio = serviciosRapidos.find(item => item.id === opcion.valor);
        if (servicio) agregarServicio(servicio.id, servicio.nombre, document.getElementById(servicio.precioId).value);
    },
    clearOnSelect: true
});

crearBuscadorSeleccion({
    inputId: 'subscription-contact',
    resultsId: 'subscription-contact-results',
    opciones: opcionesContactos
});

crearBuscadorSeleccion({
    inputId: 'contract-contact',
    resultsId: 'contract-contact-results',
    opciones: opcionesContactos
});

crearBuscadorSeleccion({
    inputId: 'contract-type',
    resultsId: 'contract-type-results',
    opciones: () => ['Instalación eléctrica', 'Conexiones eléctricas', 'Sistema de cámaras', 'Mantenimiento', 'Otro']
        .map(tipo => ({ valorSeleccionado: tipo, nombre: tipo, detalle: 'Tipo de servicio' }))
});

crearBuscadorSeleccion({
    inputId: 'contract-product',
    resultsId: 'contract-product-results',
    opciones: () => inventario.slice().sort((a, b) => a.nombre.localeCompare(b.nombre)).map(producto => ({
        valor: producto.codigo,
        nombre: producto.nombre,
        detalle: `${producto.codigo} · stock ${producto.stock}`,
        extra: formatoBs(producto.precio),
        busqueda: `${producto.nombre} ${producto.codigo}`
    }))
});

document.querySelectorAll('.nav-btn').forEach(boton => boton.addEventListener('click', () => cambiarVista(boton.dataset.view, boton)));
document.addEventListener('keydown', evento => {
    if (evento.key === 'F1') {
        evento.preventDefault();
        cambiarVista('pos');
    }
});
document.getElementById('current-date').textContent = new Date().toLocaleDateString('es-BO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
document.getElementById('kpi-products').textContent = inventario.length;
document.getElementById('kpi-low-stock').textContent = inventario.filter(producto => producto.stock <= (Number(producto.stockMinimo) || 0)).length;
if (datos.requiresSave) guardarDatos();
generarFacturasWifi();
const cortesAlIniciar = actualizarKpiWifi(false);
if (cortesAlIniciar) window.setTimeout(() => notificar(`${cortesAlIniciar} suscripción(es) llevan un mes vencidas o más; revisar corte de servicio.`, 'error'), 500);
window.setInterval(() => {
    generarFacturasWifi();
    actualizarKpiWifi(true);
    if (document.getElementById('view-wifi').classList.contains('active')) renderizarWifi();
}, 15 * 60 * 1000);
renderizarCarrito();
renderizarCaja();
barcodeInput.focus();
