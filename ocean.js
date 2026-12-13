(() => {
  const canvas = document.querySelector('#ocean');
  const research = document.querySelector('#research');
  const panel = research.querySelector('.research-content');
  const reduceTransparency = matchMedia('(prefers-reduced-transparency: reduce)');
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false });
  if (!gl) return;
  const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const maxViewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  const compact = navigator.deviceMemory <= 2 || maxTexture < 4096;
  const pixelBudget = compact ? 2560 * 1440 : 4096 * 2304;

  const vertex = `
    attribute vec2 position;
    varying vec2 screen;
    void main() {
      screen = position;
      gl_Position = vec4(position, 0., 1.);
    }
  `;

  // Reconstruct once on the GPU. Keep texture coordinates in the original
  // photograph's space, including the distances used by the swash simulation.
  const reconstruction = `
    precision highp float;
    varying vec2 screen;
    uniform sampler2D source;
    uniform vec2 size;
    uniform bool shore;

    // Catmull-Rom with the two positive taps combined by hardware filtering.
    vec3 samplePhoto(vec2 uv) {
      vec2 pixel = uv * size - .5;
      vec2 f = fract(pixel), base = floor(pixel) + .5;
      vec2 a = -.5 * f * (1. - f) * (1. - f);
      vec2 d = -.5 * f * f * (1. - f);
      vec2 c = f * (.5 + f * (2. - 1.5 * f));
      vec2 mid = 1. - a - d;
      vec2 lo = (base - 1.) / size;
      vec2 m = (base + c / mid) / size;
      vec2 hi = (base + 2.) / size;
      return a.y * (texture2D(source, lo).rgb * a.x
                  + texture2D(source, vec2(m.x,lo.y)).rgb * mid.x
                  + texture2D(source, vec2(hi.x,lo.y)).rgb * d.x)
           + mid.y * (texture2D(source, vec2(lo.x,m.y)).rgb * a.x
                    + texture2D(source, m).rgb * mid.x
                    + texture2D(source, vec2(hi.x,m.y)).rgb * d.x)
           + d.y * (texture2D(source, vec2(lo.x,hi.y)).rgb * a.x
                  + texture2D(source, vec2(m.x,hi.y)).rgb * mid.x
                  + texture2D(source, hi).rgb * d.x);
    }

    void main() {
      vec2 uv = screen * .5 + .5;
      vec3 color = samplePhoto(uv);
      vec2 dx = vec2(1.25, 0.) / size, dy = vec2(0., 1.25) / size;
      vec3 average = (texture2D(source, uv - dx).rgb + texture2D(source, uv + dx).rgb
                    + texture2D(source, uv - dy).rgb + texture2D(source, uv + dy).rgb) * .25;
      float high = dot(color - average, vec3(.23, .65, .12));
      float gain = shore ? .72 : 1.05 * (1. - smoothstep(.385, .41, uv.y));
      // Limit overshoot on high-contrast crests and leave the open sky alone.
      color += gain * high / (1. + 10. * abs(high));
      gl_FragColor = vec4(color, 1.);
    }
  `;

  const fragment = `
    precision highp float;
    varying vec2 screen;
    uniform sampler2D coast, skyPhoto, waveField;
    uniform vec2 resolution, plane;
    uniform float progress, time;
    uniform vec4 glassRect;
    uniform vec2 glassOptics;

    vec2 refractGlass(vec2 coordinates) {
      if (glassOptics.y <= 0.) return coordinates;

      vec2 local = (coordinates * .5 + .5) * resolution - glassRect.xy;
      float radius = min(glassOptics.x, min(glassRect.z, glassRect.w));
      vec2 flatHalfSize = glassRect.zw - radius;
      vec2 bevelNormal = local - clamp(local, -flatHalfSize, flatHalfSize);
      float distance = length(bevelNormal);
      float depth = radius - distance;
      float bevelWidth = radius * .66;
      if (depth <= 0. || depth >= bevelWidth) return coordinates;

      // The center transmits a straight ray. The bevel bends it inward,
      // tapering to zero at both edges of the optical band.
      float angle = 3.14159 * depth / bevelWidth;
      float curve = sin(angle) * sin(angle);
      float strength = min(10., bevelWidth * .23) * glassOptics.y;
      vec2 deflection = bevelNormal / distance * (strength * curve);
      return coordinates - 2. * deflection / resolution;
    }

    float hash(vec2 p) {
      vec3 q = fract(vec3(p.xyx) * .1031);
      q += dot(q, q.yzx + 33.33);
      return fract((q.x + q.y) * q.z);
    }

    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f *= f * (3. - 2. * f);
      return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x),
                 mix(hash(i + vec2(0., 1.)), hash(i + 1.), f.x), f.y);
    }

    const float flightHeight = 3.5;
    const float flightZ = -6.8;
    const float horizonUv = .409;

    // Height and analytic slopes of gentle, crossing swells.
    vec3 swell(vec2 p, vec2 direction, float frequency, float amplitude, float speed) {
      float phase = dot(p, direction) * frequency - time * speed;
      return vec3(amplitude * sin(phase), direction * amplitude * frequency * cos(phase));
    }

    vec3 surface(vec2 p) {
      return swell(p, vec2(.28, .96), .47, .15, 1.23)
           + swell(p, vec2(-.55, .835), .76, .070, 1.58)
           + swell(p, vec2(.81, .586), 1.16, .032, 1.94)
           + swell(p, vec2(-.19, .982), 1.72, .016, 2.35);
    }

    vec2 ripples(vec2 p, float distance) {
      float footprint = distance * 800. / resolution.y;
      return (swell(p, vec2(.48, .877), 6.4, .008, 3.3).yz
            + swell(p, vec2(-.71, .704), 10.4, .0044, 4.1).yz)
                * (1. - smoothstep(16., 75., footprint));
    }

    // Two crossing trains of small wind waves. Their normals travel in
    // world space, and mip filtering integrates distant facets into the sea.
    vec2 windWaves(vec2 point, vec2 slope) {
      vec2 p = point + slope * .065;
      vec2 q = mat2(.857, -.515, .515, .857) * p;
      vec2 a = texture2D(waveField, p * vec2(.43, .82) - vec2(.022, .105) * time).rg;
      vec2 b = texture2D(waveField, q * vec2(1.12, 1.78) - vec2(-.048, .136) * time, -.4).rg;
      vec2 capillary = texture2D(waveField, p * vec2(1.95, 3.7) +
                                a * .055 - vec2(.032, .19) * time, -.5).rg;
      return (a - .5) * vec2(.16, .29) + (b - .5) * vec2(.14, .21)
           + (capillary - .5) * vec2(.13, .24);
    }

    float imageX(float horizontalSlope) {
      float wideScreen = max(1., (resolution.x / resolution.y) / 1.78);
      return .5 + horizontalSlope * .445 / wideScreen;
    }

    vec2 horizonProjection(vec3 direction) {
      float depth = max(.01, -direction.z);
      return vec2(imageX(direction.x / depth), horizonUv + direction.y / depth * .76);
    }

    float photoCoverage(vec2 uv, vec2 feather) {
      vec2 edge = min(uv, 1. - uv);
      vec2 weight = smoothstep(vec2(.001), feather, edge);
      return weight.x * weight.y;
    }

    vec2 mirroredTile(vec2 p) {
      return 1. - abs(1. - 2. * fract(p * .5));
    }

    float coastalWaterDetail(vec2 point, vec2 slope) {
      // Sample two deep-water patches from the cover and overlap different
      // scales and directions so neither source edge nor a tile edge is visible.
      vec2 rotated = mat2(.848, -.530, .530, .848) * point;
      vec2 first = vec2(.19, .75) + vec2(.24, .21) *
                   mirroredTile(point * .48 + slope * .10);
      vec2 second = vec2(.06, .69) + vec2(.29, .21) *
                    mirroredTile(rotated * .63 + vec2(.27, .83) - slope * .12);
      float a = texture2D(coast, first).g - .206;
      float b = texture2D(coast, second).g - .206;
      float mixAmount = .18 + .64 * noise(point * .38);
      return mix(a, b, mixAmount);
    }

    vec3 skyColor(vec3 ray) {
      vec2 uv = horizonProjection(ray);
      return texture2D(skyPhoto, vec2(clamp(uv.x, .006, .994), max(.418, uv.y))).rgb;
    }

    float foamCoverage(vec3 color) {
      float brightness = min(color.r, min(color.g, color.b));
      float spread = max(color.r, max(color.g, color.b)) - brightness;
      return smoothstep(.41, .72, brightness) * (1. - smoothstep(.045, .22, spread));
    }

    vec3 animatedShore(vec2 uv, vec2 worldPoint) {
      vec3 base = texture2D(coast, uv).rgb;
      float deepWater = smoothstep(.025, .115, base.g - base.r) *
                        (1. - smoothstep(.32, .68, max(base.g, base.b)));
      vec2 ripple = vec2(sin(worldPoint.y * 2.9 - time * .60 + worldPoint.x),
                         sin(worldPoint.x * 3.2 + worldPoint.y + time * .47));
      vec2 offset = ripple * vec2(.00027, .00040) * deepWater;

      // Follow the foam/sand boundary in coast.jpg. Distances and travel below
      // are measured in source-image pixels, independently of viewport size.
      const vec2 photoPixels = vec2(1672., 941.);
      float along = uv.x;
      float front = -.120 + along * (.510 + .150 * along);
      float crossShore = (uv.y - front) * photoPixels.y;
      float surf = smoothstep(-48., -17., crossShore) *
                   (1. - smoothstep(86., 185., crossShore));
      float border = photoCoverage(uv, vec2(.018));
      surf *= border;
      // Break up the thin sunlit filaments offshore without moving the coast.
      vec2 fine = texture2D(waveField, (uv + offset) * vec2(8.8, 6.4)
                            - vec2(.008, .019) * time).rg - .5;
      float sheen = smoothstep(.05, .26, base.g - base.r);
      vec3 sparkle = vec3(.7, .95, 1.) * sheen * (.046 * fine.y
                   + .074 * smoothstep(.25, .48, fine.y + .45 * fine.x));
      if (surf <= 0.) {
        return texture2D(coast, uv + offset, -.42).rgb * (1. + ripple.x * deepWater * .009) + sparkle;
      }
      float phase = time * .94 - along * 15. + .65 * sin(along * 29.);
      float wash = 5.6 * sin(phase) + 1.35 * sin(2. * phase + .7);
      float backwash = 1.65 * sin(time * .79 + along * 22. - crossShore * .042);
      float pulse = noise(vec2(along * 45., crossShore * .022));
      vec2 landward = normalize(vec2((.510 + .300 * along) * photoPixels.y / photoPixels.x, -1.));
      vec2 alongshore = vec2(-landward.y, landward.x);
      offset -= surf * (landward * (wash * (.83 + pulse * .29) + backwash) +
                       alongshore * sin(phase + crossShore * .035)) / photoPixels;

      vec3 color = texture2D(coast, uv + offset, -.42).rgb;
      float lace = noise(uv * vec2(360., 196.) + vec2(time * .12, -time * .24));
      float incoming = smoothstep(-.48, .72, sin(phase + .85));
      color *= 1. + ripple.x * deepWater * .009;
      color += surf * foamCoverage(color) * (.055 * incoming - .035) * (.45 + .55 * lace);
      // Fine bubble edges stay attached to the same parcel of foam as it recedes.
      vec2 foamUv = (uv + offset) * photoPixels;
      float bubbles = texture2D(waveField, foamUv / 172.).b - .5;
      float flecks = texture2D(waveField, foamUv.yx / 91.).b - .5;
      float froth = smoothstep(.30, .64, color.b) * smoothstep(.24, .57, color.r);
      color += (bubbles * .15 + flecks * .082) * surf * froth + sparkle;

      // A thin advance of the photographed white foam over nearby sand.
      // Sampling seaward retains the real broken outline of each small run-up.
      float sand = smoothstep(.09, .20, color.r - color.g)
                 * smoothstep(.15, .32, color.r - color.b);
      if (sand > .01) {
        float reach = (4. + 11. * incoming) * (.76 + .46 * pulse);
        vec2 probeUv = uv + offset - landward * reach * surf / photoPixels;
        vec3 probe = texture2D(coast, probeUv).rgb;
        float film = surf * sand * foamCoverage(probe) * (.38 + .62 * lace);
        color *= 1. - film * .12;
        color = mix(color, probe, film * incoming * .55);
      }
      return color;
    }

    void main() {
      float pitch = mix(1.5707963, .036, progress);
      float cameraTravel = smoothstep(.10, 1., progress);
      vec3 camera = vec3(0., mix(6., flightHeight, cameraTravel), flightZ * cameraTravel);
      vec3 forward = vec3(0., -sin(pitch), -cos(pitch));
      vec3 up = vec3(0., cos(pitch), -sin(pitch));
      vec2 view = refractGlass(screen);
      vec3 ray = normalize(forward + up * view.y * .5095
               + vec3(view.x * resolution.x / resolution.y * .5095, 0., 0.));
      if (ray.y >= 0.) {
        gl_FragColor = vec4(skyColor(ray), 1.);
        return;
      }

      float flatDistance = min(1600., camera.y / max(-ray.y, .0001));
      vec2 flatPoint = camera.xz + ray.xz * flatDistance;
      vec2 coastUv = vec2(flatPoint.x / plane.x + .5, .5 - flatPoint.y / plane.y);
      float lift = smoothstep(.035, .65, progress);
      float coastWeight = photoCoverage(coastUv, mix(vec2(.043), vec2(.13, .26), lift));

      vec3 shore = vec3(0.);
      if (coastWeight > .0) {
        shore = animatedShore(coastUv, flatPoint);
        if (coastWeight >= .999) {
          gl_FragColor = vec4(shore, 1.);
          return;
        }
      }

      // The same camera sees both surfaces. The shore texture contributes zero
      // before any edge is reached, so no boundary texel extends into the sea.
      float distance = flatDistance;
      float displacement = (1. - coastWeight) * (1. - smoothstep(19., 52., distance));
      if (displacement > .025) {
        for (int i = 0; i < 3; i++) {
          float height = surface(camera.xz + ray.xz * distance).x;
          float estimated = (camera.y - height * displacement) / -ray.y;
          distance = mix(distance, estimated, .66);
        }
      }
      vec2 point = camera.xz + ray.xz * distance;
      vec3 wave = surface(point);
      float detail = 1. - smoothstep(27., 94., distance);
      vec2 slope = (wave.yz + ripples(point, distance)) * detail;
      vec2 facets = windWaves(point, slope) * detail;
      vec2 gradient = slope + facets;
      vec3 normal = normalize(vec3(-gradient.x, 1., -gradient.y));
      float facing = clamp(dot(-ray, normal), .0, 1.);
      float fresnel = pow(1. - facing, 4.);
      vec3 sunlight = normalize(vec3(.74, .46, -.49));
      vec3 halfVector = normalize(sunlight - ray);
      float glint = pow(max(0., dot(normal, halfVector)), 78.);

      // Color-match the water that fills the space between the two photographs.
      // Its teal shade comes from the dark-water side of the cover, not the surf.
      vec3 shoreTint = mix(vec3(.011, .185, .185), vec3(.032, .285, .274),
                           smoothstep(-5., 5., point.x));
      float variation = noise(point * .70) * .62 + noise(point * 2.7) * .38 - .5;
      vec3 blueWater = mix(vec3(.13, .245, .312), vec3(.38, .51, .59), fresnel);
      vec3 water = mix(shoreTint, blueWater, lift * (.58 + .42 * fresnel));
      water *= 1. + dot(slope, vec2(.50, -.30)) + variation * .19 * (1. - smoothstep(11., 35., distance));
      // Retire the overhead texture before it is seen edge-on. Its mirrored
      // repetitions otherwise compress into stripes during the camera tilt.
      float shallow = 1. - smoothstep(9., 29., distance);
      if (shallow > 0.) {
        float coastalDetail = coastalWaterDetail(point, slope);
        water += clamp(coastalDetail, -.12, .15) * vec3(.50, .79, .83) * shallow;
      }

      // Project the fine, irregular sea detail onto the offshore surface from
      // its reference viewpoint. As the waves move, the projection moves with them.
      vec3 fromFlight = vec3(point.x, -flightHeight, point.y - flightZ);
      vec2 seaUv = horizonProjection(fromFlight);
      // Leave texture room under the lowest visible swell, including on tall screens.
      seaUv.y = horizonUv + (seaUv.y - horizonUv) * .85;
      float bridge = smoothstep(.83, 1., progress);
      float bottomFeather = smoothstep(.002, mix(.19, .036, bridge), seaUv.y);
      float offshore = max(bridge, 1. - shallow);
      float sideFeather = smoothstep(.001, mix(.23, .065, offshore), min(seaUv.x, 1. - seaUv.x));
      float seaPhotoWeight = bottomFeather * sideFeather *
                             (1. - smoothstep(.405, .410, seaUv.y)) *
                             smoothstep(1., 3., -fromFlight.z);
      if (seaPhotoWeight > .0) {
        vec3 textureColor = texture2D(skyPhoto, seaUv, -.36).rgb;
        float tealCorrection = .68 + .32 * lift;
        textureColor *= vec3(tealCorrection, .99, .94);
        textureColor *= 1. + dot(slope, vec2(.55, -.32));
        water = mix(water, textureColor, seaPhotoWeight * mix(.62, 1., offshore) * lift);
      }
      water += glint * vec3(.095, .103, .108) * detail * lift;
      // Short ripples alternately reflect the sky and the darker body of water.
      float reflection = dot(facets, vec2(.26, -.56));
      float sunSide = smoothstep(-.3, .85, ray.x);
      float highlight = smoothstep(.062, .155, reflection + .23 * slope.y);
      water += vec3(.76, .93, 1.) * reflection * (.70 + .36 * sunSide)
             + vec3(1., .98, .89) * highlight * (.075 + .28 * sunSide);
      // Continue the distant haze to the actual sky edge without a dark strip.
      float haze = (1. - smoothstep(0., .013, -ray.y)) * lift;
      water = mix(water, texture2D(skyPhoto, vec2(clamp(seaUv.x,.006,.994), .405)).rgb,
                  haze);
      vec3 color = mix(water, shore, coastWeight);
      gl_FragColor = vec4(color, 1.);
    }
  `;

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw Error(gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  // Periodic slope and bubble fields for the two scales of water detail.
  // The same seed keeps the surface stable across resizes and reloads.
  function createWaveField() {
    const n = 256, heights = new Float32Array(n * n);
    const pixels = new Uint8ClampedArray(n * n * 4);
    let seed = 12345;
    function random() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    for (const frequency of [8, 16, 32, 64, 128]) {
      const grid = Float32Array.from({length: frequency ** 2}, random);
      const scale = n / frequency, mask = frequency - 1;
      for (let y = 0; y < n; y++) {
        const j = Math.floor(y / scale);
        const row = j * frequency, next = ((j + 1) & mask) * frequency;
        const fy = y / scale - j, v = fy * fy * (3 - 2 * fy);
        for (let x = 0; x < n; x++) {
          const i = Math.floor(x / scale), k = (i + 1) & mask;
          const fx = x / scale - i, u = fx * fx * (3 - 2 * fx);
          const a = grid[row+i] * (1-u) + grid[row+k] * u;
          const b = grid[next+i] * (1-u) + grid[next+k] * u;
          heights[y*n+x] += (a * (1-v) + b * v) * scale;
        }
      }
    }
    const cells = Float32Array.from({length: 64 * 64 * 2}, random);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const index = (y*n + x) * 4;
        const dx = heights[y*n+((x+1)&255)] - heights[y*n+((x-1)&255)];
        const dy = heights[((y+1)&255)*n+x] - heights[((y-1)&255)*n+x];
        pixels[index] = 127.5 + 26 * dx;
        pixels[index+1] = 127.5 + 26 * dy;
        let first = Infinity, second = Infinity;
        const u = x / 4 + .14 * dx, v = y / 4 + .14 * dy;
        const i = Math.floor(u), j = Math.floor(v);
        for (let b = j-1; b <= j+1; b++) {
          for (let a = i-1; a <= i+1; a++) {
            const site = ((b & 63) * 64 + (a & 63)) * 2;
            const d = (a + cells[site] - u) ** 2 + (b + cells[site+1] - v) ** 2;
            if (d < first) { second = first; first = d; }
            else if (d < second) second = d;
          }
        }
        const edge = Math.max(0, 1 - (Math.sqrt(second) - Math.sqrt(first)) * 3.6);
        pixels[index+2] = 77 + 148 * edge;
        pixels[index+3] = 255;
      }
    }
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE,
                  new Uint8Array(pixels.buffer));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  function loadTexture(url, unit) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const texture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
        resolve({ texture, unit, width: image.width, height: image.height });
      };
      image.onerror = reject;
      image.src = url;
    });
  }

  function createProgram(shader) {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, shader));
    gl.bindAttribLocation(program, 0, 'position');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw Error(gl.getProgramInfoLog(program));
    }
    return program;
  }

  function reconstructPhotos(photos) {
    if (maxTexture < 2048) return;
    const large = !compact && Math.max(screen.width, innerWidth, innerHeight) * devicePixelRatio > 2000;
    const width = large ? 4096 : 2048, height = width / 2;
    const pass = createProgram(reconstruction);
    gl.useProgram(pass);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.viewport(0, 0, width, height);
    gl.uniform1i(gl.getUniformLocation(pass, 'source'), 3);
    for (const photo of photos) {
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, photo.texture);
      gl.uniform2f(gl.getUniformLocation(pass, 'size'), photo.width, photo.height);
      gl.uniform1i(gl.getUniformLocation(pass, 'shore'), photo.unit === 0);
      const target = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + photo.unit);
      gl.bindTexture(gl.TEXTURE_2D, target);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindTexture(gl.TEXTURE_2D, photo.texture);
        gl.deleteTexture(target);
        continue;
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.deleteTexture(photo.texture);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(buffer);
    gl.deleteProgram(pass);
  }

  async function init() {
    const program = createProgram(fragment);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const uniforms = Object.fromEntries(
      ['coast', 'skyPhoto', 'resolution', 'plane', 'progress', 'time', 'glassRect', 'glassOptics']
        .map(name => [name, gl.getUniformLocation(program, name)])
    );
    gl.uniform1i(uniforms.coast, 0);
    gl.uniform1i(uniforms.skyPhoto, 1);
    gl.uniform1i(gl.getUniformLocation(program, 'waveField'), 2);

    let progress = 0, origin = 0, target = 0, start = 0, duration = 0;
    let time = 0, lastFrame = 0;
    let paused = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let dirty = true, contextLost = false;
    let glassState = [0, 0, 0, 0, 0, 0];

    function updateGlass() {
      const lensWasVisible = glassState[5] > 0;
      const mayShowGlass = !reduceTransparency.matches
        && (lensWasVisible || research.classList.contains('active'));
      const style = mayShowGlass ? getComputedStyle(panel) : null;
      const opacity = style?.visibility === 'visible' ? Number(style.opacity) : 0;
      if (opacity < .01) {
        if (!lensWasVisible) return false;
        gl.uniform2f(uniforms.glassOptics, 0, 0);
        glassState[5] = 0;
        return true;
      }

      const bounds = panel.getBoundingClientRect();
      const surface = canvas.getBoundingClientRect();
      const scaleX = canvas.width / surface.width;
      const scaleY = canvas.height / surface.height;
      const radius = parseFloat(style.borderTopLeftRadius) * bounds.width / panel.offsetWidth;
      // The ocean zoom has its own origin. Work in the transformed canvas's
      // coordinate space so the lens follows the panel during both transitions.
      const next = [
        (bounds.left + bounds.width / 2 - surface.left) * scaleX,
        (surface.bottom - bounds.top - bounds.height / 2) * scaleY,
        bounds.width / 2 * scaleX,
        bounds.height / 2 * scaleY,
        radius * scaleX,
        opacity,
      ];
      const geometryMoved = next.slice(0, 5).some((value, index) =>
        Math.abs(value - glassState[index]) > .05
      );
      if (!geometryMoved && Math.abs(opacity - glassState[5]) < .005) return false;
      glassState = next;
      gl.uniform4f(uniforms.glassRect, ...next.slice(0, 4));
      gl.uniform2f(uniforms.glassOptics, next[4], next[5]);
      return true;
    }

    window.oceanView = {
      setScene(name, instant) {
        origin = progress;
        target = name === 'flight' ? 1 : 0;
        start = performance.now();
        duration = instant ? 0 : 2700;
        dirty = true;
      },
      setPaused(value) {
        paused = value;
        dirty = true;
      },
    };

    const photos = await Promise.all([
      loadTexture('coast.jpg', 0),
      loadTexture('sky.jpg', 1),
    ]);
    const imageAspect = photos[0].width / photos[0].height;
    createWaveField();
    reconstructPhotos(photos);
    gl.useProgram(program);

    function resize() {
      const scale = Math.min(devicePixelRatio, Math.sqrt(pixelBudget / (innerWidth * innerHeight)),
                             maxViewport[0] / innerWidth, maxViewport[1] / innerHeight);
      canvas.width = Math.max(1, Math.round(innerWidth * scale));
      canvas.height = Math.max(1, Math.round(innerHeight * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniforms.resolution, canvas.width, canvas.height);
      const aspect = innerWidth / innerHeight;
      // Keep a small texture gutter outside the top-down field of view.
      const view = 6 * .5095 * 2 / .90;
      gl.uniform2f(uniforms.plane, view * Math.max(aspect, imageAspect),
                   view * Math.max(1, aspect / imageAspect));
      dirty = true;
    }

    resize();
    window.addEventListener('resize', resize);
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      contextLost = true;
      document.body.classList.remove('gpu-ready');
    });
    canvas.addEventListener('webglcontextrestored', () => location.reload());

    function frame(now) {
      requestAnimationFrame(frame);
      if (contextLost || document.hidden) return;
      const delta = lastFrame ? now - lastFrame : 0;
      const fraction = duration ? Math.max(0, Math.min(1, (now - start) / duration)) : 1;
      const eased = fraction * fraction * (3 - 2 * fraction);
      const next = origin + (target - origin) * eased;
      const moving = Math.abs(next - progress) > .000001;
      progress = next;
      const glassMoved = updateGlass();
      if (paused && !moving && !dirty && !glassMoved) return;
      // Keep the native drawing buffer at rest. Save fill rate on large
      // displays by pacing the gentle swells separately from camera movement.
      if (!dirty && !moving && !glassMoved && canvas.width * canvas.height > 4000000
          && delta < 31) return;
      lastFrame = now;
      if (!paused) time += Math.min(delta, 80) * .001;
      gl.uniform1f(uniforms.progress, progress);
      gl.uniform1f(uniforms.time, time);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      dirty = false;
    }

    frame(performance.now());
    document.body.classList.add('gpu-ready');
  }

  init().catch(error => {
    console.warn('Ocean renderer unavailable; using photographic background.', error.message);
  });
})();
