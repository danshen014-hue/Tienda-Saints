function fechaActual() {
    return new Date().toLocaleString('es-BO');
}

function obtenerTotales() {
    const total = carrito.reduce((suma, item) => suma + item.precio * item.cantidad, 0);
    return total.toFixed(2);
}

function generarReciboHTML(tipo, montoPagado, saldoPendiente, cliente, montoRecibido, cambio) {
    const total = Number(obtenerTotales());
    const metodo = document.getElementById('metodo-pago').value;
    const contenido = carrito.map(item => `
        <tr><td>${escaparHTML(item.cantidad)}</td><td>${escaparHTML(item.nombre)}</td>
        <td>${formatoBs(item.precio * item.cantidad)}</td></tr>`).join('');
    const efectivo = metodo === 'efectivo' && Number.isFinite(montoRecibido)
        ? `<p>EFECTIVO RECIBIDO: ${formatoBs(montoRecibido)}<br>CAMBIO: ${formatoBs(cambio || 0)}</p>`
        : `<p>Pago recibido: ${formatoBs(montoPagado)}</p>`;
    const detallePago = saldoPendiente > 0
        ? `<p class="balance">PAGADO: ${formatoBs(montoPagado)}<br>SALDO PENDIENTE: ${formatoBs(saldoPendiente)}</p>${efectivo}`
        : efectivo;

    if (tipo === 'rollo') {
        return `<div class="print-rollo">
            <div class="header"><h3>ELECTROPOS</h3><p>Comprobante de venta</p><p>${escaparHTML(fechaActual())}</p></div>
            <hr><p><strong>Cliente:</strong> ${escaparHTML(cliente)}</p><p><strong>Pago:</strong> ${escaparHTML(metodo.toUpperCase())}</p><hr>
            <table><thead><tr><th>Cant.</th><th>Descripción</th><th>Total</th></tr></thead><tbody>${contenido}</tbody></table>
            <hr><div class="total">TOTAL: ${formatoBs(total)}</div>${detallePago}
            <p style="text-align:center;margin-top:12px">¡Gracias por su compra!</p></div>`;
    }

    return `<div class="print-carta">
        <div class="header"><h1>ELECTROPOS</h1><p>Comprobante de venta</p><p>${escaparHTML(fechaActual())}</p></div>
        <p><strong>Cliente:</strong> ${escaparHTML(cliente)}</p><p><strong>Método de pago:</strong> ${escaparHTML(metodo.toUpperCase())}</p>
        <table><thead><tr><th>Cantidad</th><th>Descripción</th><th>Subtotal</th></tr></thead><tbody>${contenido}</tbody></table>
        <div class="total">TOTAL: ${formatoBs(total)}</div>${detallePago}
        <p style="margin-top:42px;text-align:center">_________________________<br>Firma autorizada</p></div>`;
}

function imprimirRecibo(tipo, montoPagado, saldoPendiente, cliente, montoRecibido, cambio) {
    if (!carrito.length) return alert('No hay una venta activa para imprimir.');
    const total = Number(obtenerTotales());
    const pagado = montoPagado == null ? total : Number(montoPagado);
    const campoEfectivo = document.getElementById('cash-received').value.trim();
    const recibido = montoRecibido == null && campoEfectivo ? Number(campoEfectivo) : montoRecibido;
    const cambioCalculado = cambio == null && recibido != null ? Math.max(0, recibido - pagado) : cambio;
    document.getElementById('print-area').innerHTML = generarReciboHTML(
        tipo, pagado, Number(saldoPendiente || 0), cliente || document.getElementById('cliente-nombre').value.trim() || 'Cliente de mostrador',
        recibido == null ? null : Number(recibido), Number(cambioCalculado || 0)
    );
    window.print();
}

async function imprimirEtiquetas(producto, cantidad, tipo) {
    if (tipo === 'qr' && typeof window.QRCode !== 'function') {
        throw new Error('La librería QR no está disponible.');
    }
    if (tipo === 'barcode' && typeof window.JsBarcode !== 'function') {
        throw new Error('La librería de códigos de barras no está disponible.');
    }

    const codigoEscapado = escaparHTML(producto.codigo);
    const nombreEscapado = escaparHTML(producto.nombre);
    let etiquetas;
    if (tipo === 'qr') {
        const generador = document.createElement('div');
        generador.className = 'qr-generator';
        document.body.appendChild(generador);
        new QRCode(generador, { text: producto.codigo, width: 180, height: 180, correctLevel: QRCode.CorrectLevel.M });
        const canvas = generador.querySelector('canvas');
        if (!canvas) {
            generador.remove();
            throw new Error('No fue posible generar la imagen QR.');
        }
        const qrEscapado = escaparHTML(canvas.toDataURL('image/png'));
        generador.remove();
        etiquetas = Array.from({ length: cantidad }, () => `
            <article class="product-label">
                <strong class="product-label-name">${nombreEscapado}</strong>
                <img class="qr-image" src="${qrEscapado}" alt="Código QR de ${codigoEscapado}">
                <span class="product-label-code">${codigoEscapado}</span>
                <span class="product-label-price">${formatoBs(producto.precio)}</span>
            </article>`).join('');
    } else {
        etiquetas = Array.from({ length: cantidad }, () => `
            <article class="product-label">
                <strong class="product-label-name">${nombreEscapado}</strong>
                <svg class="barcode-svg" role="img" aria-label="Código de barras ${codigoEscapado}"></svg>
                <span class="product-label-code">${codigoEscapado}</span>
                <span class="product-label-price">${formatoBs(producto.precio)}</span>
            </article>`).join('');
    }

    const area = document.getElementById('print-area');
    area.innerHTML = `<section class="print-labels">${etiquetas}</section>`;
    if (tipo === 'barcode') {
        area.querySelectorAll('.barcode-svg').forEach(svg => {
            JsBarcode(svg, producto.codigo, { format: 'CODE128', displayValue: false, margin: 0, width: 1, height: 34 });
        });
    } else {
        await Promise.all(Array.from(area.querySelectorAll('.qr-image'), image =>
            image.decode ? image.decode() : Promise.resolve()
        ));
    }
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    window.print();
}

function imprimirArqueo() {
    const ingresos = caja.ingresos.reduce((suma, item) => suma + item.monto, 0);
    const egresos = caja.egresos.reduce((suma, item) => suma + item.monto, 0);
    document.getElementById('print-area').innerHTML = `<div class="print-rollo">
        <div class="header"><h3>CIERRE DE CAJA</h3><p>${escaparHTML(fechaActual())}</p></div><hr>
        <p>Ingresos: ${formatoBs(ingresos)}</p><p>Egresos: ${formatoBs(egresos)}</p><hr>
        <div class="total">SALDO: ${formatoBs(ingresos - egresos)}</div><p style="text-align:center;margin-top:20px">Firma: ______________</p></div>`;
    window.print();
}

function imprimirReporte(tipo) {
    const ingresos = caja.ingresos.reduce((suma, item) => suma + item.monto, 0);
    const egresos = caja.egresos.reduce((suma, item) => suma + item.monto, 0);
    const movimientos = [
        ...caja.ingresos.map(item => ({ ...item, tipo: 'Ingreso' })),
        ...caja.egresos.map(item => ({ ...item, tipo: 'Egreso' }))
    ].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));
    const clase = tipo === 'rollo' ? 'print-rollo' : 'print-carta';
    const filas = movimientos.map(item => `<tr><td>${escaparHTML(item.hora)}</td><td>${escaparHTML(item.concepto)}</td><td>${item.tipo}</td><td>${formatoBs(item.monto)}</td></tr>`).join('');
    document.getElementById('print-area').innerHTML = `<div class="${clase}">
        <div class="header"><h2>REPORTE DE CAJA</h2><p>${escaparHTML(fechaActual())}</p></div>
        <table><thead><tr><th>Hora</th><th>Concepto</th><th>Tipo</th><th>Monto</th></tr></thead><tbody>${filas}</tbody></table>
        <div class="total">INGRESOS: ${formatoBs(ingresos)}<br>EGRESOS: ${formatoBs(egresos)}<br>BALANCE: ${formatoBs(ingresos - egresos)}</div>
        </div>`;
    window.print();
}

function imprimirEstadoCuenta(contactoId) {
    const contacto = contactos.find(item => item.id === contactoId);
    if (!contacto) return notificar('No se encontró el cliente para imprimir su estado de cuenta.', 'error');
    const cuentas = cuentasPorCobrar.filter(item => item.contactoId === contactoId && Number(item.saldo) > 0);
    const total = cuentas.reduce((suma, item) => suma + Number(item.saldo), 0);
    const suscripciones = wifiSuscripciones.filter(item => item.contactoId === contactoId);
    const filas = cuentas.map(item => `<tr><td>${escaparHTML(item.concepto)}</td><td>${escaparHTML(formatoFecha(item.fechaVencimiento))}</td><td>${formatoBs(item.saldo)}</td></tr>`).join('');
    const detalleWifi = suscripciones.map(item => {
        const estado = estadoSuscripcion(item);
        return `<p><strong>Suscripción WiFi:</strong> ${escaparHTML(estado.texto)} · Cuota ${formatoBs(item.cuotaMensual)} · Próximo vencimiento ${escaparHTML(formatoFecha(item.fechaProximoPago))}</p>`;
    }).join('');
    const fecha = fechaActual();
    document.getElementById('print-area').innerHTML = `<div class="print-carta">
        <div class="header"><h1>ESTADO DE CUENTA</h1><p>ELECTROPOS · ${escaparHTML(fecha)}</p></div>
        <p><strong>Cliente:</strong> ${escaparHTML(contacto.nombre)}</p>
        <p><strong>WhatsApp:</strong> ${escaparHTML(contacto.whatsapp || 'No registrado')}</p>
        ${detalleWifi}
        <table><thead><tr><th>Concepto</th><th>Vencimiento</th><th>Saldo</th></tr></thead><tbody>${filas || '<tr><td colspan="3">No hay saldos pendientes.</td></tr>'}</tbody></table>
        <div class="total">TOTAL PENDIENTE: ${formatoBs(total)}</div>
        <p style="margin-top:24px">Gracias por su preferencia.</p></div>`;
    window.print();
}

function imprimirCotizacion(contratoId) {
    const contrato = contratos.find(item => item.id === contratoId);
    if (!contrato) return notificar('No se encontró la cotización.', 'error');
    const contacto = contactos.find(item => item.id === contrato.contactoId) || { nombre: 'Cliente', whatsapp: '' };
    const filas = contrato.materiales.map(item => `<tr><td>${escaparHTML(item.cantidad)}</td><td>${escaparHTML(item.nombre)}</td><td>${formatoBs(item.precio)}</td><td>${formatoBs(item.precio * item.cantidad)}</td></tr>`).join('');
    document.getElementById('print-area').innerHTML = `<div class="print-carta">
        <div class="header"><h1>COTIZACIÓN DE SERVICIO</h1><p>ELECTROPOS · ${escaparHTML(fechaActual())}</p></div>
        <p><strong>Cliente:</strong> ${escaparHTML(contacto.nombre)}</p>
        <p><strong>WhatsApp:</strong> ${escaparHTML(contacto.whatsapp || 'No registrado')}</p>
        <p><strong>Proyecto:</strong> ${escaparHTML(contrato.titulo)} · ${escaparHTML(contrato.tipo)}</p>
        <table><thead><tr><th>Cant.</th><th>Material / producto</th><th>Precio</th><th>Subtotal</th></tr></thead>
        <tbody>${filas || '<tr><td colspan="4">Sin materiales asociados</td></tr>'}
        <tr><td colspan="3"><strong>Mano de obra</strong></td><td>${formatoBs(contrato.manoObra)}</td></tr></tbody></table>
        <div class="total">TOTAL: ${formatoBs(contrato.total)}<br>Adelanto: ${formatoBs(contrato.adelanto)}<br>Saldo: ${formatoBs(contrato.saldo)}</div>
        <p><strong>Estado:</strong> ${escaparHTML(contrato.estado)}</p></div>`;
    window.print();
}
