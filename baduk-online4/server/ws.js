// 외부 라이브러리 없이 구현한 최소한의 웹소켓(RFC 6455) 서버.
// 브라우저와 서버가 연결을 유지한 채 메시지를 주고받기 위해 사용한다.
// (텍스트 메시지, ping/pong, close만 지원 — 이 서비스에 필요한 만큼만)

const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 64 * 1024; // 한 메시지 최대 64KB

class WSConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.closed = false;
    this.alive = true;
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._finish());
    socket.on('error', () => this._finish());
  }

  _finish() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD)) return this.terminate();
        len = Number(big);
        offset = 10;
      }
      if (len > MAX_PAYLOAD || !masked) return this.terminate(); // 브라우저가 보내는 프레임은 항상 마스킹됨
      if (this.buffer.length < offset + 4 + len) return; // 아직 다 안 옴

      const mask = this.buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(this.buffer.subarray(offset + 4, offset + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buffer = this.buffer.subarray(offset + 4 + len);

      if (opcode === 0x8) { // close
        this._writeFrame(0x8, Buffer.alloc(0));
        this.socket.end();
        return this._finish();
      }
      if (opcode === 0x9) { this._writeFrame(0xa, payload); continue; } // ping → pong
      if (opcode === 0xa) { this.alive = true; continue; } // pong
      if (opcode === 0x1 || opcode === 0x0) {
        this.fragments.push(payload);
        if (Buffer.concat(this.fragments).length > MAX_PAYLOAD) return this.terminate();
        if (fin) {
          const text = Buffer.concat(this.fragments).toString('utf8');
          this.fragments = [];
          this.emit('message', text);
        }
        continue;
      }
      // 바이너리 등 지원하지 않는 프레임은 무시
    }
  }

  _writeFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    this.socket.write(Buffer.concat([header, payload]));
  }

  send(text) {
    this._writeFrame(0x1, Buffer.from(text, 'utf8'));
  }

  ping() {
    this._writeFrame(0x9, Buffer.alloc(0));
  }

  close() {
    this._writeFrame(0x8, Buffer.alloc(0));
    this.socket.end();
    this._finish();
  }

  terminate() {
    this.socket.destroy();
    this._finish();
  }
}

/** HTTP 서버의 path 경로로 들어오는 웹소켓 연결을 받는다. */
function attachWebSocket(httpServer, path, onConnection) {
  httpServer.on('upgrade', (req, socket) => {
    const url = (req.url || '').split('?')[0];
    const key = req.headers['sec-websocket-key'];
    if (url !== path || !key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    socket.setNoDelay(true);
    onConnection(new WSConnection(socket), req);
  });
}

module.exports = { attachWebSocket };
