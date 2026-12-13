(() => {
  const canvas = document.querySelector('#ocean');
  const research = document.querySelector('#research');
  const panel = research.querySelector('.research-content');
  const reduceTransparency = matchMedia('(prefers-reduced-transparency: reduce)');
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false });
  if (!gl) return;

  const vertex = `
    attribute vec2 position;
    varying vec2 screen;
    void main() {
      screen = position;
      gl_Position = vec4(position, 0., 1.);
    }
  `;

  const fragment = `
    precision highp float;
    varying vec2 screen;
    uniform sampler2D coast, skyPhoto;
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
      if (surf <= 0.) {
        return texture2D(coast, uv + offset).rgb * (1. + ripple.x * deepWater * .009);
      }
      float phase = time * .94 - along * 15. + .65 * sin(along * 29.);
      float wash = 5.6 * sin(phase) + 1.35 * sin(2. * phase + .7);
      float backwash = 1.65 * sin(time * .79 + along * 22. - crossShore * .042);
      float pulse = noise(vec2(along * 45., crossShore * .022));
      vec2 landward = normalize(vec2((.510 + .300 * along) * photoPixels.y / photoPixels.x, -1.));
      vec2 alongshore = vec2(-landward.y, landward.x);
      offset -= surf * (landward * (wash * (.83 + pulse * .29) + backwash) +
                       alongshore * sin(phase + crossShore * .035)) / photoPixels;

      vec3 color = texture2D(coast, uv + offset).rgb;
      float lace = noise(uv * vec2(360., 196.) + vec2(time * .12, -time * .24));
      float incoming = smoothstep(-.48, .72, sin(phase + .85));
      color *= 1. + ripple.x * deepWater * .009;
      color += surf * foamCoverage(color) * (.055 * incoming - .035) * (.45 + .55 * lace);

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
      float detail = 1. - smoothstep(52., 190., distance);
      vec2 slope = (wave.yz + ripples(point, distance)) * detail;
      vec3 normal = normalize(vec3(-slope.x, 1., -slope.y));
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
      water *= 1. + dot(slope, vec2(.50, -.30)) + variation * .19 * detail;
      float coastalDetail = coastalWaterDetail(point, slope);
      water += coastalDetail * vec3(.50, .79, .83) * detail;

      // Project the fine, irregular sea detail onto the offshore surface from
      // its reference viewpoint. As the waves move, the projection moves with them.
      vec3 fromFlight = vec3(point.x, -flightHeight, point.y - flightZ);
      vec2 seaUv = horizonProjection(fromFlight);
      // Leave texture room under the lowest visible swell, including on tall screens.
      seaUv.y = horizonUv + (seaUv.y - horizonUv) * .85;
      float bridge = smoothstep(.83, 1., progress);
      float bottomFeather = smoothstep(.002, mix(.19, .036, bridge), seaUv.y);
      float sideFeather = smoothstep(.001, mix(.23, .065, bridge), min(seaUv.x, 1. - seaUv.x));
      float seaPhotoWeight = bottomFeather * sideFeather *
                             (1. - smoothstep(.405, .410, seaUv.y)) *
                             smoothstep(1., 3., -fromFlight.z);
      if (seaPhotoWeight > .0) {
        vec3 textureColor = texture2D(skyPhoto, seaUv).rgb;
        float tealCorrection = .68 + .32 * lift;
        textureColor *= vec3(tealCorrection, .99, .94);
        textureColor *= 1. + dot(slope, vec2(.55, -.32));
        water = mix(water, textureColor, seaPhotoWeight * mix(.62, 1., bridge) * lift);
      }
      water += glint * vec3(.095, .103, .108) * detail * lift;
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

  function loadTexture(url, unit) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
        resolve(image.width / image.height);
      };
      image.onerror = reject;
      image.src = url;
    });
  }

  async function init() {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw Error(gl.getProgramInfoLog(program));
    }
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

    const [imageAspect] = await Promise.all([
      loadTexture('coast.jpg', 0),
      loadTexture('sky.jpg', 1),
    ]);

    function resize() {
      const scale = Math.min(devicePixelRatio, 2, Math.sqrt(2200000 / (innerWidth * innerHeight)));
      canvas.width = Math.round(innerWidth * scale);
      canvas.height = Math.round(innerHeight * scale);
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
      const delta = lastFrame ? now - lastFrame : 0;
      lastFrame = now;
      if (contextLost || document.hidden) return;
      const fraction = duration ? Math.max(0, Math.min(1, (now - start) / duration)) : 1;
      const eased = fraction * fraction * (3 - 2 * fraction);
      const next = origin + (target - origin) * eased;
      const moving = Math.abs(next - progress) > .000001;
      progress = next;
      const glassMoved = updateGlass();
      if (paused && !moving && !dirty && !glassMoved) return;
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
