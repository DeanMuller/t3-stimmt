import type { AsanaLocalCheck, AsanaSiteCheck } from "@t3tools/contracts/asana";

export interface StagingBrowser {
  origin: string;
  credentials?: { username: string; password: string } | undefined;
}

export const pageBrowserCheck = (check: AsanaLocalCheck) => `async page => {
  const {url,expected}=${JSON.stringify(check)},origin=new URL(url).origin,ctx=page.context();
  await ctx.route("**/*",async route=>{
    if(new URL(route.request().url()).origin!==origin||!["GET","HEAD"].includes(route.request().method()))return route.abort();
    const r=await route.fetch({maxRedirects:0,timeout:10000});
    return r.status()>=300&&r.status()<400?route.abort():route.fulfill({response:r});
  });
  await ctx.routeWebSocket("**/*",s=>s.close());
  const shot=async(tab,width,height,file)=>{
    await tab.setViewportSize({width,height});
    const res=await tab.goto(url,{waitUntil:"domcontentloaded",timeout:10000});
    if(!res?.ok()||new URL(tab.url()).origin!==origin)throw Error("Page unavailable");
    const m=tab.getByText(expected,{exact:false}).filter({visible:true}).first();
    await m.waitFor({state:"visible",timeout:5000});await m.scrollIntoViewIfNeeded({timeout:5000});
    await tab.screenshot({path:file,animations:"disabled",timeout:5000});
  };
  const mTab=await ctx.newPage();
  try{await Promise.all([shot(page,1440,900,"desktop.png"),shot(mTab,390,844,"mobile.png")]);}
  finally{await mTab.close();}
  return "asana-check-passed";
}`;

export function siteBrowserCheck(
  site: AsanaSiteCheck,
  port: number,
  unavailable: string,
  remote?: StagingBrowser,
) {
  const payload = JSON.stringify({
    ...site,
    port,
    unavailable,
    origin: remote?.origin ?? "http://127.0.0.1:" + port,
    credentials: remote?.credentials,
  });
  return String.raw`async page => {
  const {kind,path,expected,unavailable,origin,credentials}=${payload},start=origin+"/"+path;
  const reqCheck=(v,n)=>{if(!v)throw Error(n)};
  let missingImages=false;
  const checkDevice=async mobile=>{
    const device=mobile?"mobile":"desktop"; let step="page";
    const context=await page.context().browser().newContext({
      ...(credentials?{httpCredentials:{...credentials,origin}}:{}),
      viewport:mobile?{width:390,height:844}:{width:1440,height:900},isMobile:mobile,hasTouch:mobile,serviceWorkers:"block"
    });
    try {
      let adds=0;
      const isAdd=req=>kind==="magento"&&req.method()==="POST"&&/^\/(?:stimmt_ajaxcart|checkout)\/cart\/add(?:\/|$)/.test(new URL(req.url()).pathname);
      await context.routeWebSocket("**/*",s=>s.close());
      await context.route("**/*",async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin||u.username||u.password)return route.abort();
        if(isAdd(req)){if(++adds>1)return route.abort();}else if(!["GET","HEAD"].includes(req.method()))return route.abort();
        const r=await route.fetch({maxRedirects:0,timeout:35000}).catch(()=>null);
        return !r||(r.status()>=300&&r.status()<400)?route.abort():route.fulfill({response:r});
      });
      const tab=await context.newPage(); tab.setDefaultTimeout(12000);
      const open=async url=>{const r=await tab.goto(url,{waitUntil:"domcontentloaded",timeout:35000});reqCheck(r?.ok()&&tab.url()===url,"page");};
      const shot=async file=>{
        await tab.screenshot({path:file+".png",animations:"disabled",timeout:10000});
        missingImages||=await tab.evaluate(()=>Array.from(document.images).some(i=>{const b=i.getBoundingClientRect();return i.currentSrc&&i.complete&&!i.naturalWidth&&b.width>1&&b.height>1&&b.top<innerHeight&&b.bottom>0&&b.left<innerWidth&&b.right>0;}));
      };
      const press=el=>mobile?el.tap():el.click();
      await open(start);
      if(expected){step="text";const t=tab.getByText(expected,{exact:false}).filter({visible:true}).first();await t.waitFor({state:"visible"});await t.scrollIntoViewIfNeeded();}
      if(kind==="magento"){
        step="quantity";
        const form=tab.locator("#product_addtocart_form"),qty=form.locator("#qty"),add=form.locator("#product-addtocart-button");
        const sku=await form.getAttribute("data-product-sku"),price=Number(await tab.locator(".product-info-main [data-price-type=finalPrice]").first().getAttribute("data-price-amount"));
        reqCheck(sku&&price>0,"product");
        const down=form.locator(".decrease-qty"),up=form.locator(".increase-qty");
        if(await up.count()||await down.count()){
          await tab.waitForFunction(()=>window.require?.defined?.("Stimmt_ProductQtyButtons/js/view/product/view/qty_change")&&document.querySelector("#qty")?.value);
          await add.scrollIntoViewIfNeeded();
          await press(down);reqCheck(await qty.inputValue()==="1","minimum");
          await qty.fill("4");await press(up);reqCheck(await qty.inputValue()==="5","increment");
          await qty.fill("3");await press(down);
        } else {await qty.fill("2");await qty.blur();}
        reqCheck(await qty.inputValue()==="2"&&!adds,"quantity");
        await add.scrollIntoViewIfNeeded();await tab.mouse.move(1,1);await shot(device);
        step="cart";
        const [res]=await Promise.all([tab.waitForResponse(r=>isAdd(r.request()),{timeout:30000}),press(add)]);
        reqCheck(res.ok(),"add");await res.finished();await open(origin+"/checkout/cart/");
        const row=tab.locator(".cart.item"),count=row.locator("input.qty");await count.waitFor({state:"visible"});
        reqCheck(adds===1&&await row.count()===1&&await count.inputValue()==="2"&&await count.getAttribute("data-cart-item-id")===sku,"cart");
        reqCheck(Number((await row.locator(".subtotal .price").first().innerText()).replace(/\D/g,""))===Math.round(price*200),"subtotal");
        await row.scrollIntoViewIfNeeded();await shot("flow-"+device);
        if(unavailable){
          step="stock";await open(origin+"/"+unavailable);
          const sold=tab.locator(".product-info-main .stock.unavailable, .product-info-main .out-of-stock").first();
          await sold.waitFor({state:"visible"});
          reqCheck(!await tab.locator("#product-addtocart-button, #product_addtocart_form #qty, .sticky-addtocart-bar button.tocart").count(),"stock");
          await sold.scrollIntoViewIfNeeded();if(!mobile)await shot("unavailable");
        }
      } else {
        step="link";
        const heading=tab.locator("h1:visible, main h2:visible").first(),title=(await heading.innerText()).trim();
        reqCheck(title.length>0,"heading");
        const links=tab.locator("main a[href]:visible, [role=main] a[href]:visible");
        const entry=await links.evaluateAll(ls=>ls.findIndex(l=>{if(!URL.canParse(l.href))return false;const u=new URL(l.href);return u.origin===location.origin&&!u.search&&!u.hash&&!u.username&&!u.password&&u.pathname!==location.pathname&&u.pathname!=="/"&&!l.download&&!l.target&&!/^\/(?:admin|actions|login|logout|account|checkout|cart|api)(?:\/|$)/i.test(u.pathname)&&!/\.[a-z0-9]+$/i.test(u.pathname)&&l.innerText.trim().length>0;}));
        reqCheck(entry>=0,"internal link");
        const link=links.nth(entry),target=await link.evaluate(a=>a.href);
        await tab.waitForLoadState("load");if(!expected)await link.scrollIntoViewIfNeeded();await shot(device);
        const [res]=await Promise.all([tab.waitForResponse(r=>r.request().isNavigationRequest()&&r.url()===target),press(link)]);
        reqCheck(res.ok(),"entry");await tab.waitForURL(target,{waitUntil:"domcontentloaded"});
        const second=(await heading.innerText()).trim();reqCheck(second&&second!==title,"destination");
        await tab.waitForLoadState("load");await shot("flow-"+device);
        step="back";await tab.goBack({waitUntil:"domcontentloaded"});
        reqCheck(tab.url()===start&&(await heading.innerText()).trim()===title,"back");
      }
      return null;
    } catch {return {device,step};}
    finally {await Promise.all(context.pages().map(t=>t.close()));await context.unrouteAll({behavior:"wait"});await context.close();}
  };
  const [dErr,mErr]=await Promise.all([checkDevice(false),checkDevice(true)]);
  return dErr??mErr??(missingImages?"asana-check-passed-missing-images":"asana-check-passed");
}`;
}

// The host supplies these files from the server bundle, outside the agent's worktree.
// Only the unprivileged application container executes code from that worktree.
export const siteSandbox = String.raw`set -euo pipefail
export LC_ALL=C
DOCKER_HOST=$(printenv DOCKER_HOST || true)
id=$1; [[ "$id" =~ ^t3-site-[a-f0-9-]{36}$ ]]; label="tech.stimmt.t3.asana=$id"
[[ -z "$DOCKER_HOST" || "$DOCKER_HOST" = unix://* ]] || exit 10
[[ "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" = unix://* ]] || exit 10
clean() {
  local o
  o=$(docker ps -aq --filter "label=$label") || return 1; [ -n "$o" ] && docker rm -fv $o >/dev/null 2>&1 || :
  o=$(docker network ls -q --filter "label=$label") || return 1; [ -n "$o" ] && docker network rm $o >/dev/null 2>&1 || return 1
  o=$(docker volume ls -q --filter "label=$label") || return 1; [ -n "$o" ] && docker volume rm $o >/dev/null 2>&1 || return 1
  test -z "$(docker ps -aq --filter "label=$label")"
}
if [ "$2" = clean ]; then for _ in 1 2 3; do clean && exit 0; sleep 1; done; exit 12; fi
root=$(cd "$2" && pwd -P); tree=$(cd "$3" && pwd -P); kind=$4; target=$5; assets=$6
export COPYFILE_DISABLE=1; proof=$(pwd -P); cd "$root"
test "$root" != "$tree" -a -f vendor/autoload.php -a ! -L vendor
test "$(git -C "$tree" rev-parse --path-format=absolute --git-common-dir)" = "$root/.git"
conf=.ddev/config.yaml; compose=.ddev/.ddev-docker-compose-full.yaml
site=$(awk '$1=="name:"{print $2}' "$conf"); php=$(awk '$1=="php_version:"{gsub(/"/,"",$2);print "php"$2}' "$conf")
test "$(sed -n 's/^ *com.ddev.approot: //p' "$compose" | head -1)" = "$root"
test "$(sed -n 's/^ *com.ddev.site-name: //p' "$compose" | head -1)" = "$site"
image() { awk -v p="$1" '$1=="image:" && index($2,p)==1 {print $2;exit}' "$compose"; }
webImage=$(image ddev/ddev-webserver:); dbImage=$(image ddev/ddev-dbserver-mysql-)
[[ "$site" =~ ^[a-z0-9][a-z0-9-]{0,62}$ && "$php" =~ ^php8\.[1-5]$ ]]
[[ "$webImage" =~ ^ddev/ddev-webserver:v[0-9.]+(-$site-built)?$ && "$dbImage" =~ ^ddev/ddev-dbserver-mysql-8\.[04]:v[0-9.]+(-$site-built)?$ ]]
if [ "$kind" = magento ]; then
  grep -Eq '^type: +magento2 *$' "$conf" && test -f "$tree/bin/magento"
  searchImage=$(image opensearchproject/opensearch:); [[ "$searchImage" =~ ^opensearchproject/opensearch:[0-9.]+$ ]]
  docker image inspect "$searchImage" >/dev/null; docroot=pub
else
  test "$kind" = craft && grep -Eq '^type: +craftcms *$' "$conf" && test -f "$tree/craft"; docroot=web
fi
test -f "$tree/$docroot/index.php"
git --no-optional-locks -C "$tree" diff --quiet --no-ext-diff --no-textconv HEAD -- composer.json composer.lock || exit 20
docker image inspect "$webImage" "$dbImage" alpine:latest nginx:alpine >/dev/null
checkSource() { [[ "$(docker volume inspect "$1" --format '{{index .Labels "com.docker.compose.project"}}')" = "ddev-$site" ]] && test -z "$(docker ps -q --filter "volume=$1")"; }
checkSource "$site-mariadb"; [ "$kind" = magento ] && checkSource "ddev-$site"_opensearch
test -z "$(docker ps -q --filter "label=com.ddev.site-name=$site")"
echo copying
clone() {
  docker volume inspect "$2" >/dev/null 2>&1 && exit 12
  docker volume create --label "$label" "$2" >/dev/null
  docker run --pull=never --rm --label "$label" --network none --mount "type=volume,source=$1,target=/original,readonly,volume-nocopy" --mount "type=volume,source=$2,target=/copy,volume-nocopy" alpine:latest sh -ec 'cp -a /original/. /copy/; chown "$(stat -c %u:%g /original)" /copy'
  checkSource "$1"
}
clone "$site-mariadb" "$id-db" & p_db=$!
[ "$kind" = magento ] && { clone "ddev-$site"_opensearch "$id-search" & p_os=$!; }
docker network create --internal --label "$label" "$id" >/dev/null & p_n1=$!
docker network create --label "$label" "$id-view" >/dev/null & p_n2=$!
wait "$p_db" "$p_n1" "$p_n2"; [ "$kind" = magento ] && wait "$p_os"
start() { local s=$1; shift; docker run --pull=never --label "$label" --network "$id" --name "$id-$s" --network-alias "$s" --security-opt no-new-privileges --no-healthcheck -d --rm "$@" >/dev/null; }
start db --mount "type=volume,src=$id-db,dst=/var/lib/mysql,volume-nocopy" --entrypoint /bin/bash "$dbImage" -ec 'exec mysqld --no-defaults --user="$(stat -c %u /var/lib/mysql/db)" --datadir=/var/lib/mysql --socket=/tmp/mysql.sock --pid-file=/tmp/mysql.pid --bind-address=0.0.0.0 --skip-log-bin --mysqlx=OFF --event-scheduler=OFF --skip-name-resolve' & p_sdb=$!
[ "$kind" = magento ] && { start opensearch --mount "type=volume,src=$id-search,dst=/usr/share/opensearch/data,volume-nocopy" -e discovery.type=single-node -e cluster.name=docker-cluster -e DISABLE_SECURITY_PLUGIN=true -e DISABLE_INSTALL_DEMO_CONFIG=true -e OPENSEARCH_JAVA_OPTS="-Xms512m -Xmx512m" "$searchImage" & p_sos=$!; }
start web --user www-data --cap-drop ALL --workdir /tmp --entrypoint /bin/sleep "$webImage" 4500
wait "$p_sdb"; [ "$kind" = magento ] && wait "$p_sos"
docker exec "$id-web" mkdir /tmp/shop
web() { docker exec -i -w /tmp/shop "$id-web" "$@"; }
copyFiles() { local from=$1; shift; tar -C "$from" --exclude='.env*' --exclude=license.key --exclude='*.sql' --exclude='*.sql.gz' --exclude='app/etc/env.php' --exclude='pub/media' --exclude='pub/static' --exclude='web/cpresources' --exclude='web/cache' --exclude='web/uploads' --exclude='web/local-uploads' -cf - "$@" | web tar --no-same-owner -xf - 2>/dev/null; }
echo building; copyFiles "$root" vendor
files=(composer.json composer.lock); vite=false
if [ "$kind" = magento ]; then
  files+=(app bin lib pub setup phpserver); [ -d "$tree/local-packages" ] && files+=(local-packages)
else
  files+=(bootstrap.php craft config templates web)
  for dir in modules plugins translations migrations src; do [ -d "$tree/$dir" ] && files+=("$dir"); done
  for file in "$tree"/vite.config.{ts,mts,js,mjs,cts,cjs}; do [ -f "$file" ] && vite=true && break; done
  if [ "$vite" = true ]; then
    modules=$tree
    if [ ! -f "$tree/node_modules/vite/bin/vite.js" ]; then
      modules=$root
      for input in package.json package-lock.json yarn.lock pnpm-lock.yaml; do if [ -f "$root/$input" ] || [ -f "$tree/$input" ]; then cmp -s "$root/$input" "$tree/$input"; fi; done
    fi
    test -f "$modules/node_modules/vite/bin/vite.js"; copyFiles "$modules" node_modules; files+=(package.json)
    for file in "$tree"/{*.config.*,tsconfig*.json,.browserslistrc,.stylelintrc*}; do [ -f "$file" ] && files+=("${"$"}{file##*/}"); done
  fi
fi
copyFiles "$tree" "${"$"}{files[@]}"
[ "$vite" = true ] && web node node_modules/vite/bin/vite.js build
if [ "$kind" = craft ] && [ -d "$assets/$site" ]; then web mkdir -p web/assets; tar -C "$assets/$site" -cf - . | web tar --no-same-owner -C web/assets -xf - 2>/dev/null; fi
if [ "$kind" = magento ]; then
  web mkdir -p pub/media pub/static generated var
  for base in "$root/pub/media" "$assets/$site"; do [ -d "$base" ] || continue; for dir in catalog/product wysiwyg logo snowdog/menu; do [ -d "$base/$dir" ] && tar -C "$base" -cf - "$dir" | web tar --no-same-owner -C pub/media -xf - 2>/dev/null; done; done
  if [ -d vendor/magento/magento2-base/lib/web/jquery/uppy ]; then web mkdir -p lib/web/jquery/uppy; web cp -R vendor/magento/magento2-base/lib/web/jquery/uppy/. lib/web/jquery/uppy/; fi
fi
cd "$proof"
docker create --pull=never --name "$id-edge" --label "$label" --network "$id-view" --publish 127.0.0.1::8080 --entrypoint nginx nginx:alpine -g 'daemon off;' >/dev/null
docker network connect "$id" "$id-edge"; docker cp nginx.conf "$id-edge:/etc/nginx/nginx.conf"; docker start "$id-edge" >/dev/null
port=$(docker port "$id-edge" 8080/tcp | cut -d: -f2); [[ "$port" =~ ^[0-9]{4,5}$ ]]
deps=match; cmp -s "$root/composer.lock" "$tree/composer.lock" || deps=differ
web "$php" -d display_errors=stderr -d memory_limit=2G -- "$kind" "$port" "$target" "$deps" < setup.php > params.json
if [ "$kind" = magento ]; then
  read -r theme locale < <(web cat /tmp/theme.txt)
  [[ "$theme" =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9_-]+$ && "$locale" =~ ^[a-z]{2}_[A-Z]{2}$ ]]
  web "$php" -d memory_limit=2G bin/magento setup:db:status
  web "$php" -d memory_limit=2G bin/magento setup:static-content:deploy -f --area frontend --theme "$theme" --no-parent --jobs 4 "$locale"
  router=phpserver/router.php
else
  router=/tmp/serve.php; web sh -c 'cat > /tmp/serve.php' < router.php
fi
docker exec -d -e PHP_CLI_SERVER_WORKERS=4 -w /tmp/shop "$id-web" "$php" -d memory_limit=2G -d display_errors=0 -d sendmail_path=/bin/false -S 0.0.0.0:8080 -t "$docroot" "$router"
web "$php" -r 'for ($n=0;$n<60;$n++) {if (@fsockopen("127.0.0.1",8080)) exit(0);usleep(100000);}exit(1);'
echo ready`;

export const siteProxy = String.raw`events { worker_connections 512; }
http { access_log off; server {
  listen 8080; server_name 127.0.0.1; if ($host != 127.0.0.1) {return 404;}
  add_header Content-Security-Policy "default-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; connect-src 'self'; form-action 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'" always;
  location ~* ^/(admin|actions|graphql|rest/[^/]+/V1/customers|checkout/onepage)(/|$) {return 403;}
  location / {
    if ($request_method !~ ^(GET|HEAD|POST)$) {return 405;}
    set $cart "$request_method:$uri"; if ($cart ~ ^POST:(?!/(stimmt_ajaxcart|checkout)/cart/add(/|$))) {return 403;}
    proxy_set_header Host $http_host; proxy_buffer_size 128k; proxy_buffers 8 128k; proxy_pass http://web:8080;
  }
}}`;

export const craftRouter = String.raw`<?php
$f=realpath('web'.parse_url($_SERVER['REQUEST_URI'],PHP_URL_PATH));
if($f&&str_starts_with($f,realpath('web').'/')&&is_file($f)&&pathinfo($f,PATHINFO_EXTENSION)!=='php')return false;
$_SERVER['SCRIPT_NAME']='/index.php';$_SERVER['SCRIPT_FILENAME']=realpath('web/index.php');require 'web/index.php';`;

export const siteBootstrap = String.raw`<?php
[,$kind,$port,$target,$deps]=$argv; $params=['port'=>(int)$port,'differentLock'=>$deps==='differ']; $base="http://127.0.0.1:$port/";
for($i=0;;++$i){try{$pdo=new PDO('mysql:host=db;dbname=db;charset=utf8mb4','db','db');break;}catch(PDOException $e){if($i>=180)throw $e;usleep(250000);}}
function one($sql,$a=[]){global $pdo;$q=$pdo->prepare($sql);$q->execute($a);return $q->fetchColumn();}
$key=bin2hex(random_bytes(16));
if($kind==='craft'){
  $t=one("SELECT table_name FROM information_schema.tables WHERE table_schema='db' AND table_name REGEXP '(^|_)elements_sites$' LIMIT 1");
  if(!$t)exit(20); $p=substr($t,0,-14); if(!preg_match('/^[a-zA-Z0-9_]*$/D',$p))exit(20);
  $env=['CRAFT_ENVIRONMENT'=>'testing','ENVIRONMENT'=>'testing','CRAFT_APP_ID'=>'local-verification','CRAFT_SECURITY_KEY'=>$key,'SECURITY_KEY'=>$key,'CRAFT_SYSTEM_NAME'=>'Local verification','CRAFT_WEB_ROOT'=>getcwd().'/web','CRAFT_WEB_URL'=>$base,'PRIMARY_SITE_URL'=>$base,'DEFAULT_SITE_URL'=>$base,'SITE_URL'=>$base,'IS_DDEV_PROJECT'=>'true','CRAFT_RUN_QUEUE_AUTOMATICALLY'=>'false','CRAFT_DEV_MODE'=>'false','CRAFT_ALLOW_ADMIN_CHANGES'=>'false','CRAFT_ALLOW_UPDATES'=>'false','CRAFT_ENABLE_TEMPLATE_CACHING'=>'false','CRAFT_DISALLOW_ROBOTS'=>'true','VITE_USE_DEV_SERVER'=>'false','OBJECT_STORAGE_SERVER'=>'127.0.0.1','OBJECT_STORAGE_REGION'=>'local','OBJECT_STORAGE_BUCKET'=>'local','OBJECT_STORAGE_ENDPOINT_TYPE'=>'path','OBJECT_STORAGE_CDN'=>$base.'assets/','OBJECT_STORAGE_ACCESS_KEY'=>'local','OBJECT_STORAGE_SECRET_KEY'=>'local','SYSTEM_EMAIL_ADDRESS'=>'noreply@example.invalid','CLIENT_EMAIL'=>'local@example.invalid','CLIENT_NAME'=>'Local verification','CRAFT_IS_SYSTEM_LIVE'=>'true'];
  foreach(['DRIVER'=>'mysql','SERVER'=>'db','DATABASE'=>'db','USER'=>'db','PASSWORD'=>'db','PORT'=>'3306','TABLE_PREFIX'=>$p] as $n=>$v)$env['CRAFT_DB_'.$n]=$env['DB_'.$n]=$v;
  foreach(glob('config/project/sites/*.yaml') as $f){$y=file_get_contents($f);if(preg_match('/^baseUrl: [\x27"]?\$([A-Z_0-9]*SITE_URL[A-Z_0-9]*)/m',$y,$m))$env[$m[1]]=preg_match('/^primary: true/m',$y)?$base:$base.strtolower($m[1]).'/';}
  $out='';foreach($env as $n=>$v)$out.="$n=\"$v\"\n"; file_put_contents('.env',$out);
  if(!is_dir('storage'))mkdir('storage'); echo json_encode($params+['page'=>$target,'unavailable'=>'']); exit;
}
file_put_contents('app/etc/env.php',"<?php\nreturn ".var_export(['MAGE_MODE'=>'developer','backend'=>['frontName'=>'admin'],'crypt'=>['key'=>$key],'db'=>['table_prefix'=>'','connection'=>['default'=>['host'=>'db','dbname'=>'db','username'=>'db','password'=>'db','active'=>'1','engine'=>'innodb','model'=>'mysql4']]],'resource'=>['default_setup'=>['connection'=>'default']],'session'=>['save'=>'files'],'cache_types'=>array_fill_keys(['config','layout','collections','reflection','db_ddl','compiled_config','eav','config_integration','config_integration_api','config_webservice','translate'],1),'directories'=>['document_root_is_pub'=>true],'install'=>['date'=>gmdate('r')]],true).";\n");
$pdo->beginTransaction();
foreach(['web/unsecure/base_url'=>$base,'web/secure/base_url'=>$base,'web/unsecure/base_media_url'=>$base.'media/','web/secure/base_media_url'=>$base.'media/','web/unsecure/base_static_url'=>$base.'static/','web/secure/base_static_url'=>$base.'static/','web/secure/use_in_frontend'=>'0','web/secure/use_in_adminhtml'=>'0','web/cookie/cookie_domain'=>'','web/cookie/cookie_path'=>'/','web/url/redirect_to_base'=>'0','web/url/use_store'=>'0','web/seo/use_rewrites'=>'1','system/smtp/disable'=>'1','dev/js/minify_files'=>'0','dev/css/minify_files'=>'0','dev/js/merge_files'=>'0','dev/css/merge_css_files'=>'0','dev/static/sign'=>'0','dev/js/enable_js_bundling'=>'0','catalog/search/engine'=>'opensearch','catalog/search/opensearch_server_hostname'=>'opensearch','catalog/search/opensearch_server_port'=>'9200','catalog/search/opensearch_enable_auth'=>'0','trustedshops_trustedshops/rich_snippets/product_page'=>'0'] as $n=>$v){one('DELETE FROM core_config_data WHERE path=?',[$n]);one("INSERT INTO core_config_data (scope,scope_id,path,value) VALUES ('default',0,?,?)",[$n,$v]);}
$pdo->commit();
$w=(int)one('SELECT website_id FROM store_website WHERE is_default=1');
$s=(int)one('SELECT default_store_id FROM store_group g JOIN store_website w ON g.group_id=w.default_group_id WHERE w.website_id=?',[$w]);
$cv=fn($p)=>one("SELECT value FROM core_config_data WHERE path=? AND (scope='default' OR (scope='websites' AND scope_id=?) OR (scope='stores' AND scope_id=?)) ORDER BY FIELD(scope,'stores','websites','default') LIMIT 1",[$p,$w,$s]);
$theme=one('SELECT theme_path FROM theme WHERE theme_id=?',[$cv('design/theme/theme_id')]);
$locale=$cv('general/locale/code')?:'en_US';
$stock=(int)one("SELECT stock_id FROM inventory_stock_sales_channel s JOIN store_website w ON w.code=s.code WHERE w.website_id=? AND s.type='website'",[$w]);
if(!$w||!$s||!$theme||!$stock)exit(20);
file_put_contents('/tmp/theme.txt',"$theme $locale\n");
$prod=fn($a,$p)=>one("SELECT u.request_path FROM catalog_product_entity p JOIN inventory_stock_$stock s ON s.sku=p.sku JOIN url_rewrite u ON u.entity_id=p.entity_id AND u.entity_type='product' AND u.store_id=$s AND u.redirect_type=0 AND u.is_autogenerated=1 LEFT JOIN catalog_product_index_price pr ON pr.entity_id=p.entity_id AND pr.website_id=$w AND pr.customer_group_id=0 JOIN catalog_product_entity_int st ON st.entity_id=p.entity_id AND st.store_id=0 AND st.attribute_id=(SELECT attribute_id FROM eav_attribute WHERE attribute_code='status' AND entity_type_id=4) JOIN catalog_product_entity_int vi ON vi.entity_id=p.entity_id AND vi.store_id=0 AND vi.attribute_id=(SELECT attribute_id FROM eav_attribute WHERE attribute_code='visibility' AND entity_type_id=4) WHERE st.value=1 AND vi.value=4 AND p.type_id='simple' AND p.required_options=0 AND u.request_path REGEXP '^[a-zA-Z][.a-zA-Z0-9_-]*$' AND (CHAR_LENGTH(u.request_path)>=8 OR ?!='') AND (?='' OR u.request_path=?) AND ".($a?'s.is_salable=1 AND s.quantity>=5 AND pr.final_price>0':'s.is_salable=0 AND s.quantity<=0').' ORDER BY CHAR_LENGTH(u.request_path),p.entity_id DESC LIMIT 1',[$p,$p,$p]);
$page=$prod(true,$target); if(!$page)exit(21);
echo json_encode($params+['page'=>$page,'unavailable'=>$prod(false,'')?:'']);`;
