/**
 * HTTP agent for the tests that talk to a real Express server on 127.0.0.1 (T13.21 crash fix).
 *
 * Why this exists: a fresh TCP connection per request (`agent: false` plus `Connection: close`)
 * makes Node 24 on Windows exit now and then with 0xC0000409 (STATUS_STACK_BUFFER_OVERRUN, a
 * stack-cookie fast-fail inside libuv's loopback connect, see libuv/libuv#5274). Vitest then
 * reports "Worker exited unexpectedly". No project code is involved: a 30 line script with
 * node:http only (3000 requests, new connection each) died in 3 of 12 runs, and the same script
 * with a keep-alive agent in 0 of 25. A few long-lived connections avoid the connect path.
 *
 * Use `agent: loopbackAgent` in http.request and do not send `Connection: close`. A server that
 * closes a connection (closeAllConnections in teardown) simply makes the agent open a new one.
 */
import http from "node:http";

export const loopbackAgent = new http.Agent({ keepAlive: true, maxSockets: 8, maxFreeSockets: 8 });
