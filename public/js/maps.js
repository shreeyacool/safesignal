'use strict';

const FOREST_SAGE_STYLE = [
  { elementType: 'geometry', stylers: [{ color: '#eef3ed' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#2b4233' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#f7faf7' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#d4e4d6' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#e4ebe4' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#d5e2d7' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#c4d9d2' }] }
];

let googleScriptPromise = null;

export function loadGoogleMapsApi(apiKey) {
  if (!apiKey) return Promise.resolve(false);
  if (window.google && window.google.maps) return Promise.resolve(true);
  if (googleScriptPromise) return googleScriptPromise;

  googleScriptPromise = new Promise((resolve) => {
    const callbackName = '__safesignalMapsReady';
    window[callbackName] = () => {
      resolve(true);
    };
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places,geometry&callback=${callbackName}`;
    script.async = true;
    script.defer = true;
    script.onerror = () => {
      googleScriptPromise = null;
      resolve(false);
    };
    document.head.appendChild(script);
  });
  return googleScriptPromise;
}

export class SafeSignalMap {
  constructor(containerEl, { center, apiKey, onClick }) {
    this.containerEl = containerEl;
    this.center = center;
    this.apiKey = apiKey || '';
    this.onClick = onClick;
    this.mode = 'none';
    this.gmap = null;
    this.lmap = null;
    this.layers = [];
    this.directionsRenderer = null;
  }

  async init() {
    this.clearLayers();
    this.containerEl.innerHTML = '';

    if (this.apiKey) {
      const ok = await loadGoogleMapsApi(this.apiKey);
      if (ok && window.google && window.google.maps) {
        this.mode = 'google';
        this.gmap = new window.google.maps.Map(this.containerEl, {
          center: { lat: this.center.lat, lng: this.center.lng },
          zoom: 13,
          styles: FOREST_SAGE_STYLE,
          mapTypeControl: false,
          streetViewControl: false
        });
        this.directionsRenderer = new window.google.maps.DirectionsRenderer({
          map: this.gmap,
          suppressMarkers: true,
          polylineOptions: { strokeColor: '#355440', strokeWeight: 5, strokeOpacity: 0.88 }
        });
        if (this.onClick) {
          this.gmap.addListener('click', (e) => {
            this.onClick({ lat: e.latLng.lat(), lng: e.latLng.lng() });
          });
        }
        return 'google';
      }
    }

    // Fallback: Leaflet + OpenStreetMap
    if (window.L) {
      this.mode = 'leaflet';
      this.lmap = window.L.map(this.containerEl).setView([this.center.lat, this.center.lng], 13);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors'
      }).addTo(this.lmap);
      if (this.onClick) {
        this.lmap.on('click', (e) => {
          this.onClick({ lat: e.latlng.lat, lng: e.latlng.lng });
        });
      }
      return 'leaflet';
    }

    return 'none';
  }

  attachAutocomplete(inputEl, onPlaceSelected) {
    if (this.mode !== 'google' || !window.google?.maps?.places) return;
    const ac = new window.google.maps.places.Autocomplete(inputEl, {
      fields: ['name', 'formatted_address', 'geometry']
    });
    ac.addListener('place_changed', () => {
      const place = ac.getPlace();
      if (!place.geometry || !place.geometry.location) return;
      onPlaceSelected({
        name: place.name || place.formatted_address || inputEl.value,
        lat: place.geometry.location.lat(),
        lng: place.geometry.location.lng()
      });
    });
  }

  clearLayers() {
    for (const item of this.layers) {
      if (this.mode === 'google' && item.setMap) item.setMap(null);
      if (this.mode === 'leaflet' && item.remove) item.remove();
    }
    this.layers = [];
    if (this.directionsRenderer) {
      this.directionsRenderer.setDirections({ routes: [] });
    }
  }

  resize() {
    if (this.mode === 'leaflet' && this.lmap) {
      setTimeout(() => this.lmap.invalidateSize(), 120);
    } else if (this.mode === 'google' && this.gmap) {
      window.google.maps.event.trigger(this.gmap, 'resize');
    }
  }

  panTo(lat, lng, zoom = 14) {
    if (this.mode === 'google' && this.gmap) {
      this.gmap.panTo({ lat, lng });
      this.gmap.setZoom(zoom);
    } else if (this.mode === 'leaflet' && this.lmap) {
      this.lmap.setView([lat, lng], zoom);
    }
  }

  addMarker({ lat, lng, title, color = '#355440', html = '', radius = 8 }) {
    if (this.mode === 'google' && this.gmap) {
      const marker = new window.google.maps.Marker({
        position: { lat, lng },
        map: this.gmap,
        title,
        icon: {
          path: window.google.maps.SymbolPath.CIRCLE,
          scale: radius,
          fillColor: color,
          fillOpacity: 0.92,
          strokeColor: '#ffffff',
          strokeWeight: 2
        }
      });
      if (html) {
        const info = new window.google.maps.InfoWindow({ content: html });
        marker.addListener('click', () => info.open(this.gmap, marker));
      }
      this.layers.push(marker);
      return marker;
    }

    if (this.mode === 'leaflet' && this.lmap) {
      const marker = window.L.circleMarker([lat, lng], {
        radius,
        color: '#ffffff',
        weight: 2,
        fillColor: color,
        fillOpacity: 0.92
      }).addTo(this.lmap);
      if (html || title) marker.bindPopup(html || `<strong>${title}</strong>`);
      this.layers.push(marker);
      return marker;
    }
    return null;
  }

  addCircle({ lat, lng, radiusM, color = '#4c7058', fillOpacity = 0.16 }) {
    if (this.mode === 'google' && this.gmap) {
      const circle = new window.google.maps.Circle({
        map: this.gmap,
        center: { lat, lng },
        radius: radiusM,
        strokeColor: color,
        strokeOpacity: 0.7,
        strokeWeight: 1.5,
        fillColor: color,
        fillOpacity
      });
      this.layers.push(circle);
      return circle;
    }
    if (this.mode === 'leaflet' && this.lmap) {
      const circle = window.L.circle([lat, lng], {
        radius: radiusM,
        color,
        weight: 1.5,
        fillColor: color,
        fillOpacity
      }).addTo(this.lmap);
      this.layers.push(circle);
      return circle;
    }
    return null;
  }

  drawRoute(origin, destination) {
    if (!origin || !destination) return;
    if (this.mode === 'google' && this.gmap && window.google?.maps?.DirectionsService) {
      const svc = new window.google.maps.DirectionsService();
      svc.route(
        {
          origin: { lat: origin.lat, lng: origin.lng },
          destination: { lat: destination.lat, lng: destination.lng },
          travelMode: window.google.maps.TravelMode.DRIVING
        },
        (result, status) => {
          if (status === 'OK') {
            this.directionsRenderer.setDirections(result);
          } else {
            this.drawPolyline([origin, destination]);
          }
        }
      );
      return;
    }
    this.drawPolyline([origin, destination]);
  }

  drawPolyline(points) {
    if (this.mode === 'google' && this.gmap) {
      const line = new window.google.maps.Polyline({
        path: points.map((p) => ({ lat: p.lat, lng: p.lng })),
        geodesic: true,
        strokeColor: '#355440',
        strokeOpacity: 0.9,
        strokeWeight: 4,
        map: this.gmap
      });
      this.layers.push(line);
    } else if (this.mode === 'leaflet' && this.lmap) {
      const line = window.L.polyline(
        points.map((p) => [p.lat, p.lng]),
        { color: '#355440', weight: 4, opacity: 0.9, dashArray: '6 4' }
      ).addTo(this.lmap);
      this.layers.push(line);
      this.lmap.fitBounds(line.getBounds(), { padding: [36, 36] });
    }
  }
}
