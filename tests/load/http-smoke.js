// Local-only availability probe. Use a dedicated local emulator, never a live service.
import http from 'k6/http';
import { check, sleep } from 'k6';
export const options={vus:2,duration:'15s',thresholds:{http_req_failed:['rate<0.01']}};
const base=__ENV.BASE_URL;
if(!base || !/^http:\/\/(127\.0\.0\.1|localhost):[0-9]+$/.test(base))throw new Error('Set BASE_URL to a local loopback emulator, with a port.');
export default function(){
  const health=http.get(base+'/api/health');
  check(health,{'health returns 200':r=>r.status===200,'health identifies API':r=>r.body.includes('unknown-api')});
  sleep(2);
}
