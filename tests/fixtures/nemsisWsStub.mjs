/**
 * A stand-in state NEMSIS web service for local tests (the public NEMSIS_V3_core.wsdl's three operations).
 * Nothing real is contacted. Listens on 127.0.0.1 on a free port.
 *
 *   const stub = await startNemsisWsStub({ submitCodes: [0], retrieveCodes: [3] });
 *   ... createNemsisWsClient({ endpoint: stub.url, allowedEndpoints: [stub.url], checkTarget: async () => {} })
 *   await stub.close();
 *
 * Answers:
 *   - wrong password → -1 for any operation
 *   - QueryLimit → limit `limitKb` (default 2048), code 51
 *   - SubmitData → the next code from `submitCodes` (default 1), a new handle; reports with `svrl` findings
 *   - RetrieveStatus → -43 for an unknown handle, else the next code from `retrieveCodes` (default 1)
 *   - `fault: true` → a SOAP fault with HTTP 500; `httpStatus` → that status with an HTML body
 *
 * Standalone (for the Functions emulator, NEMSIS_WS_STUB_URL): node tests/fixtures/nemsisWsStub.mjs [port]
 */
import http from "node:http";
import { pathToFileURL } from "node:url";

const SOAP_NS = "http://schemas.xmlsoap.org/soap/envelope/";
const NS = "http://ws.nemsis.org/";

function text(xml, name) {
  const m = new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([^<]*)</(?:[\\w.-]+:)?${name}>`).exec(xml);
  return m ? m[1] : null;
}

function soap(body, prefix = "S") {
  return `<?xml version="1.0" encoding="UTF-8"?><${prefix}:Envelope xmlns:${prefix}="${SOAP_NS}"><${prefix}:Body>${body}</${prefix}:Body></${prefix}:Envelope>`;
}

function svrl(findings = []) {
  const asserts = findings.map(({ role, text: t }) => `<svrl:failed-assert role="${role}" location="/x"><svrl:text>${t}</svrl:text></svrl:failed-assert>`).join("");
  return `<ns2:schematronReport><ns2:completeSchematronReport><ns2:completeReport><ns2:payloadOfXmlElement><svrl:schematron-output xmlns:svrl="http://purl.oclc.org/dsdl/svrl">${asserts}</svrl:schematron-output></ns2:payloadOfXmlElement></ns2:completeReport></ns2:completeSchematronReport></ns2:schematronReport>`;
}

export async function startNemsisWsStub({
  password = "good-password",
  limitKb = 2048,
  submitCodes = [],
  retrieveCodes = [],
  findings = [],
  xmlErrors = 0,
  fault = false,
  httpStatus = 0,
  delayMs = 0,
  port = 0,
} = {}) {
  const handles = new Set();
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", async () => {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const op = text(body, "requestType");
      const payload = (/<(?:[\w.-]+:)?payloadOfXmlElement>([\s\S]*)<\/(?:[\w.-]+:)?payloadOfXmlElement>/.exec(body) || [])[1] || "";
      requests.push({ op, soapAction: req.headers.soapaction || "", contentType: req.headers["content-type"] || "", body, payload });
      if (httpStatus) {
        res.writeHead(httpStatus, { "Content-Type": "text/html" }).end("<html><body>Unavailable</body></html>");
        return;
      }
      if (fault) {
        res.writeHead(500, { "Content-Type": "text/xml" }).end(soap(`<S:Fault><faultcode>S:Server</faultcode><faultstring>Internal error near ${payload.slice(0, 20)}</faultstring></S:Fault>`));
        return;
      }
      const ok = text(body, "password") === password;
      let out;
      if (op === "QueryLimit") {
        out = `<ns2:QueryLimitResponse xmlns:ns2="${NS}"><ns2:requestType>QueryLimit</ns2:requestType><ns2:limit>${ok ? limitKb : -1}</ns2:limit><ns2:statusCode>${ok ? 51 : -1}</ns2:statusCode></ns2:QueryLimitResponse>`;
      } else if (op === "SubmitData") {
        const handle = `stub-${++n}`;
        handles.add(handle);
        const code = ok ? (submitCodes.length ? submitCodes.shift() : 1) : -1;
        const reports = `<ns2:reports><ns2:xmlValidationErrorReport><ns2:totalErrorCount>${xmlErrors}</ns2:totalErrorCount></ns2:xmlValidationErrorReport>${svrl(findings)}</ns2:reports>`;
        out = `<ns2:SubmitDataResponse xmlns:ns2="${NS}"><ns2:requestType>SubmitData</ns2:requestType><ns2:requestHandle>${handle}</ns2:requestHandle><ns2:statusCode>${code}</ns2:statusCode>${ok ? reports : ""}</ns2:SubmitDataResponse>`;
      } else if (op === "RetrieveStatus") {
        const handle = text(body, "requestHandle");
        const code = !ok ? -1 : !handles.has(handle) ? -43 : retrieveCodes.length ? retrieveCodes.shift() : 1;
        const result = code > 0 ? `<ns2:retrieveResult><ns2:retrieveSubmitStatus><ns2:xmlValidationErrorReport><ns2:totalErrorCount>0</ns2:totalErrorCount></ns2:xmlValidationErrorReport>${svrl(findings)}</ns2:retrieveSubmitStatus></ns2:retrieveResult>` : "";
        out = `<ns2:RetrieveStatusResponse xmlns:ns2="${NS}"><ns2:requestType>RetrieveStatus</ns2:requestType><ns2:statusCode>${code}</ns2:statusCode><ns2:requestHandle>${handle}</ns2:requestHandle>${result}</ns2:RetrieveStatusResponse>`;
      } else {
        res.writeHead(500, { "Content-Type": "text/xml" }).end(soap("<S:Fault><faultcode>S:Client</faultcode><faultstring>Unknown operation</faultstring></S:Fault>"));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" }).end(soap(out));
    });
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/nemsisWs`;
  return {
    url,
    requests,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const stub = await startNemsisWsStub({ port: Number(process.argv[2]) || 0 });
  console.log(`NEMSIS web service stub at ${stub.url} (password "good-password")`);
}
