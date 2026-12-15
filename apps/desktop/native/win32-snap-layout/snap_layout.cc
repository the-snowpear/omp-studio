// Win32 native HTMAXBUTTON subclass helper for Windows 11 Snap Layouts on
// custom-drawn Electron titlebars.
//
// Pure N-API (NAPI_VERSION=8): ABI-stable across Node and Electron versions,
// zero external npm dependencies, and zero JS execution inside WndProc.
//
// How it works:
// - Renderer draws the minimize / maximize / close buttons in HTML/CSS with
//   `-webkit-app-region: no-drag` (avoiding accidental drag behavior and giving
//   automatic DOM fallback when the addon is absent).
// - Renderer reports the maximize button's physical client-space RECT when
//   layout, window size, or DPI changes (or `null` when occluded/disabled).
// - Electron/Chromium on Windows may host a child `Chrome_RenderWidgetHostHWND`
//   that handles `WM_NCHITTEST` before the top-level `Chrome_WidgetWin_1` (for
//   instance, returning `HTCAPTION` for drag regions directly without calling
//   the parent's subclass). We subclass both the top-level HWND and any child
//   `Chrome_RenderWidgetHostHWND`:
//     1. Child returns `HTTRANSPARENT` (-1) inside the maximize button RECT so
//        Windows always delegates hit-testing to the top-level HWND.
//     2. Top-level HWND returns `HTMAXBUTTON` (9) inside the RECT (preserving
//        native top/corner resize borders when not maximized), which prompts
//        Windows 11 DWM to display the native Snap Layouts flyout on hover.
// - Because `HTMAXBUTTON` delivers pointer events as `WM_NC*` rather than DOM
//   events, this subclass tracks hover/press/click in C++ and swallows
//   `WM_NCLBUTTONDOWN` / `WM_NCLBUTTONUP` / `WM_NCLBUTTONDBLCLK` on
//   `HTMAXBUTTON` (preventing classic Win32 ghost button painting), posting
//   state transitions asynchronously to JS via `napi_threadsafe_function`.

#define NAPI_VERSION 8
#include <node_api.h>

#ifdef _WIN32

#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>

#include <cstdint>
#include <cstring>
#include <mutex>
#include <unordered_map>

namespace {

constexpr UINT_PTR kParentSubclassId = 0x4F4D5053u; // "OMPS"
constexpr UINT_PTR kChildSubclassId = 0x4F4D5043u;  // "OMPC"

enum class SnapEvent : uint32_t {
  HoverEnter = 1,
  HoverLeave = 2,
  PressStart = 3,
  PressCancel = 4,
  Click = 5,
};

const char* EventName(SnapEvent ev) {
  switch (ev) {
    case SnapEvent::HoverEnter: return "hover-enter";
    case SnapEvent::HoverLeave: return "hover-leave";
    case SnapEvent::PressStart: return "press-start";
    case SnapEvent::PressCancel: return "press-cancel";
    case SnapEvent::Click: return "click";
  }
  return "";
}

struct WindowState {
  HWND hwnd = nullptr;
  HWND child_hwnd = nullptr;
  RECT rect = {0, 0, 0, 0};
  bool has_rect = false;
  bool hovered = false;
  bool pressed = false;
  bool tracking_nc_leave = false;
  napi_threadsafe_function tsfn = nullptr;
};

std::mutex g_states_mutex;
std::unordered_map<HWND, WindowState*> g_states;

LRESULT CALLBACK ChildSubclassProc(
    HWND hwnd,
    UINT uMsg,
    WPARAM wParam,
    LPARAM lParam,
    UINT_PTR uIdSubclass,
    DWORD_PTR dwRefData);

void CallJsEvent(napi_env env, napi_value js_cb, void* /*context*/, void* data) {
  const auto code = static_cast<SnapEvent>(reinterpret_cast<uintptr_t>(data));
  if (env == nullptr || js_cb == nullptr) {
    return;
  }
  napi_value undefined = nullptr;
  napi_get_undefined(env, &undefined);
  napi_value arg = nullptr;
  napi_create_string_utf8(env, EventName(code), NAPI_AUTO_LENGTH, &arg);
  napi_call_function(env, undefined, js_cb, 1, &arg, nullptr);
}

void EmitEvent(WindowState* state, SnapEvent ev) {
  if (state == nullptr || state->tsfn == nullptr) return;
  napi_call_threadsafe_function(
      state->tsfn,
      reinterpret_cast<void*>(static_cast<uintptr_t>(ev)),
      napi_tsfn_nonblocking);
}

void ClearHover(WindowState* state) {
  if (state->hovered) {
    state->hovered = false;
    EmitEvent(state, SnapEvent::HoverLeave);
  }
  state->tracking_nc_leave = false;
}

void ClearPress(WindowState* state) {
  if (state->pressed) {
    state->pressed = false;
    EmitEvent(state, SnapEvent::PressCancel);
  }
}

void TrackNonClientLeave(WindowState* state) {
  if (state->tracking_nc_leave) return;
  TRACKMOUSEEVENT tme = {};
  tme.cbSize = sizeof(tme);
  tme.dwFlags = TME_NONCLIENT | TME_LEAVE;
  tme.hwndTrack = state->hwnd;
  if (TrackMouseEvent(&tme)) {
    state->tracking_nc_leave = true;
  }
}

bool IsResizeBorderHit(LRESULT hit) {
  switch (hit) {
    case HTTOP:
    case HTTOPLEFT:
    case HTTOPRIGHT:
    case HTLEFT:
    case HTRIGHT:
    case HTBOTTOM:
    case HTBOTTOMLEFT:
    case HTBOTTOMRIGHT:
      return true;
    default:
      return false;
  }
}

HWND FindRenderWidgetChild(HWND parent) {
  HWND found = nullptr;
  EnumChildWindows(
      parent,
      [](HWND child, LPARAM lParam) -> BOOL {
        wchar_t cls[64] = {};
        if (GetClassNameW(child, cls, 64) > 0 &&
            wcscmp(cls, L"Chrome_RenderWidgetHostHWND") == 0) {
          *reinterpret_cast<HWND*>(lParam) = child;
          return FALSE;
        }
        return TRUE;
      },
      reinterpret_cast<LPARAM>(&found));
  return found;
}

void DetachChild(WindowState* state) {
  if (state == nullptr || state->child_hwnd == nullptr) return;
  HWND child = state->child_hwnd;
  state->child_hwnd = nullptr;
  if (IsWindow(child)) {
    RemoveWindowSubclass(child, ChildSubclassProc, kChildSubclassId);
  }
}

void SyncChildSubclass(WindowState* state) {
  if (state == nullptr || state->hwnd == nullptr || !IsWindow(state->hwnd)) return;
  HWND current = FindRenderWidgetChild(state->hwnd);
  if (current == state->child_hwnd) return;
  DetachChild(state);
  if (current != nullptr && IsWindow(current)) {
    if (SetWindowSubclass(current, ChildSubclassProc, kChildSubclassId, reinterpret_cast<DWORD_PTR>(state))) {
      state->child_hwnd = current;
    }
  }
}

void ReleaseState(WindowState* state) {
  if (state == nullptr) return;
  DetachChild(state);
  if (state->tsfn != nullptr) {
    napi_release_threadsafe_function(state->tsfn, napi_tsfn_abort);
    state->tsfn = nullptr;
  }
  delete state;
}

LRESULT CALLBACK ChildSubclassProc(
    HWND hwnd,
    UINT uMsg,
    WPARAM wParam,
    LPARAM lParam,
    UINT_PTR uIdSubclass,
    DWORD_PTR dwRefData) {
  auto* state = reinterpret_cast<WindowState*>(dwRefData);

  switch (uMsg) {
    case WM_NCHITTEST: {
      if (state != nullptr && state->has_rect && state->hwnd != nullptr) {
        POINT pt = {GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam)};
        if (ScreenToClient(state->hwnd, &pt) && PtInRect(&state->rect, pt)) {
          // Let Windows bubble WM_NCHITTEST to the top-level Chrome_WidgetWin_1
          // subclass, which checks resize borders and returns HTMAXBUTTON.
          return HTTRANSPARENT;
        }
      }
      break;
    }

    case WM_MOUSEMOVE: {
      if (state != nullptr) {
        ClearHover(state);
        if (state->pressed && (GetKeyState(VK_LBUTTON) & 0x8000) == 0) {
          ClearPress(state);
        }
      }
      break;
    }

    case WM_LBUTTONUP: {
      if (state != nullptr) {
        ClearPress(state);
      }
      break;
    }

    case WM_NCDESTROY: {
      RemoveWindowSubclass(hwnd, ChildSubclassProc, uIdSubclass);
      if (state != nullptr && state->child_hwnd == hwnd) {
        state->child_hwnd = nullptr;
      }
      return DefSubclassProc(hwnd, uMsg, wParam, lParam);
    }

    default:
      break;
  }

  return DefSubclassProc(hwnd, uMsg, wParam, lParam);
}

LRESULT CALLBACK ParentSubclassProc(
    HWND hwnd,
    UINT uMsg,
    WPARAM wParam,
    LPARAM lParam,
    UINT_PTR uIdSubclass,
    DWORD_PTR dwRefData) {
  auto* state = reinterpret_cast<WindowState*>(dwRefData);

  switch (uMsg) {
    case WM_PARENTNOTIFY: {
      if (state != nullptr && (LOWORD(wParam) == WM_CREATE || LOWORD(wParam) == WM_DESTROY)) {
        SyncChildSubclass(state);
      }
      break;
    }

    case WM_SIZE:
    case WM_SHOWWINDOW: {
      if (state != nullptr) {
        SyncChildSubclass(state);
      }
      break;
    }

    case WM_NCHITTEST: {
      const LRESULT base = DefSubclassProc(hwnd, uMsg, wParam, lParam);
      if (state == nullptr || !state->has_rect) {
        return base;
      }
      // Preserve native resize borders on non-maximized windows so the user can
      // still resize from the very top/right edge of the window.
      if (!IsZoomed(hwnd) && IsResizeBorderHit(base)) {
        return base;
      }
      POINT pt = {GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam)};
      if (!ScreenToClient(hwnd, &pt)) {
        return base;
      }
      if (PtInRect(&state->rect, pt)) {
        return HTMAXBUTTON;
      }
      return base;
    }

    case WM_NCMOUSEMOVE: {
      if (state != nullptr) {
        if (wParam == HTMAXBUTTON) {
          if (!state->hovered) {
            state->hovered = true;
            EmitEvent(state, SnapEvent::HoverEnter);
          }
          TrackNonClientLeave(state);
        } else {
          ClearHover(state);
          if (state->pressed && (GetKeyState(VK_LBUTTON) & 0x8000) == 0) {
            ClearPress(state);
          }
        }
      }
      break;
    }

    case WM_NCMOUSELEAVE: {
      if (state != nullptr) {
        ClearHover(state);
        if (state->pressed && (GetKeyState(VK_LBUTTON) & 0x8000) == 0) {
          ClearPress(state);
        }
      }
      break;
    }

    case WM_MOUSEMOVE: {
      if (state != nullptr) {
        ClearHover(state);
        if (state->pressed && (GetKeyState(VK_LBUTTON) & 0x8000) == 0) {
          ClearPress(state);
        }
      }
      break;
    }

    case WM_NCLBUTTONDOWN:
    case WM_NCLBUTTONDBLCLK: {
      if (state != nullptr && wParam == HTMAXBUTTON) {
        if (!state->hovered) {
          state->hovered = true;
          EmitEvent(state, SnapEvent::HoverEnter);
        }
        TrackNonClientLeave(state);
        if (!state->pressed) {
          state->pressed = true;
          EmitEvent(state, SnapEvent::PressStart);
        }
        // Swallow: forwarding HTMAXBUTTON press to DefWindowProc triggers
        // Windows' legacy non-client button painting and modal tracking loop.
        return 0;
      }
      break;
    }

    case WM_NCLBUTTONUP: {
      if (state != nullptr && wParam == HTMAXBUTTON) {
        const bool was_pressed = state->pressed;
        state->pressed = false;
        if (was_pressed) {
          EmitEvent(state, SnapEvent::Click);
        }
        return 0;
      }
      if (state != nullptr) {
        ClearPress(state);
      }
      break;
    }

    case WM_LBUTTONUP:
    case WM_CAPTURECHANGED: {
      if (state != nullptr) {
        ClearPress(state);
      }
      break;
    }

    case WM_ACTIVATE: {
      if (state != nullptr && LOWORD(wParam) == WA_INACTIVE) {
        ClearHover(state);
        ClearPress(state);
      }
      break;
    }

    case WM_NCDESTROY: {
      RemoveWindowSubclass(hwnd, ParentSubclassProc, uIdSubclass);
      WindowState* owned = nullptr;
      {
        std::lock_guard<std::mutex> lock(g_states_mutex);
        auto it = g_states.find(hwnd);
        if (it != g_states.end() && it->second == state) {
          owned = it->second;
          g_states.erase(it);
        }
      }
      const LRESULT res = DefSubclassProc(hwnd, uMsg, wParam, lParam);
      ReleaseState(owned);
      return res;
    }

    default:
      break;
  }

  return DefSubclassProc(hwnd, uMsg, wParam, lParam);
}

bool ExtractHwnd(napi_env env, napi_value value, HWND* out_hwnd) {
  bool is_buffer = false;
  if (napi_is_buffer(env, value, &is_buffer) != napi_ok || !is_buffer) {
    return false;
  }
  void* data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, value, &data, &length) != napi_ok ||
      data == nullptr || length < sizeof(HWND)) {
    return false;
  }
  HWND hwnd = nullptr;
  std::memcpy(&hwnd, data, sizeof(HWND));
  if (hwnd == nullptr) {
    return false;
  }
  *out_hwnd = hwnd;
  return true;
}

bool ReadIntProperty(napi_env env, napi_value obj, const char* name, LONG* out) {
  napi_value prop = nullptr;
  if (napi_get_named_property(env, obj, name, &prop) != napi_ok) return false;
  double num = 0;
  if (napi_get_value_double(env, prop, &num) != napi_ok) return false;
  *out = static_cast<LONG>(num);
  return true;
}

napi_value Attach(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2] = {};
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 2) {
    napi_throw_type_error(env, nullptr, "attach(hwndBuffer, onEvent) requires 2 arguments");
    return nullptr;
  }

  HWND hwnd = nullptr;
  if (!ExtractHwnd(env, args[0], &hwnd) || !IsWindow(hwnd)) {
    napi_throw_type_error(env, nullptr, "Invalid HWND buffer");
    return nullptr;
  }

  napi_valuetype cb_type = napi_undefined;
  if (napi_typeof(env, args[1], &cb_type) != napi_ok || cb_type != napi_function) {
    napi_throw_type_error(env, nullptr, "onEvent must be a function");
    return nullptr;
  }

  napi_value resource_name = nullptr;
  napi_create_string_utf8(env, "omp-win32-snap-layout", NAPI_AUTO_LENGTH, &resource_name);

  napi_threadsafe_function tsfn = nullptr;
  if (napi_create_threadsafe_function(
          env,
          args[1],
          nullptr,
          resource_name,
          0,
          1,
          nullptr,
          nullptr,
          nullptr,
          CallJsEvent,
          &tsfn) != napi_ok) {
    napi_throw_error(env, nullptr, "Failed to create threadsafe function");
    return nullptr;
  }
  // Do not keep Node/Electron alive because of a window hook callback.
  napi_unref_threadsafe_function(env, tsfn);

  WindowState* previous = nullptr;
  auto* next = new WindowState();
  next->hwnd = hwnd;
  next->tsfn = tsfn;

  {
    std::lock_guard<std::mutex> lock(g_states_mutex);
    auto it = g_states.find(hwnd);
    if (it != g_states.end()) {
      previous = it->second;
      next->rect = previous->rect;
      next->has_rect = previous->has_rect;
      g_states.erase(it);
      DetachChild(previous);
    }
    if (!SetWindowSubclass(hwnd, ParentSubclassProc, kParentSubclassId, reinterpret_cast<DWORD_PTR>(next))) {
      ReleaseState(next);
      if (previous != nullptr) {
        SyncChildSubclass(previous);
        g_states.emplace(hwnd, previous);
      }
      napi_throw_error(env, nullptr, "SetWindowSubclass failed");
      return nullptr;
    }
    SyncChildSubclass(next);
    g_states.emplace(hwnd, next);
  }

  ReleaseState(previous);

  napi_value ok = nullptr;
  napi_get_boolean(env, true, &ok);
  return ok;
}

napi_value SetMaximizeRect(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2] = {};
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 2) {
    napi_throw_type_error(env, nullptr, "setMaximizeRect(hwndBuffer, rect | null) requires 2 arguments");
    return nullptr;
  }

  HWND hwnd = nullptr;
  if (!ExtractHwnd(env, args[0], &hwnd)) {
    return nullptr;
  }

  napi_valuetype rect_type = napi_undefined;
  napi_typeof(env, args[1], &rect_type);

  RECT next_rect = {0, 0, 0, 0};
  bool has_rect = false;
  if (rect_type == napi_object) {
    LONG left = 0, top = 0, right = 0, bottom = 0;
    if (ReadIntProperty(env, args[1], "left", &left) &&
        ReadIntProperty(env, args[1], "top", &top) &&
        ReadIntProperty(env, args[1], "right", &right) &&
        ReadIntProperty(env, args[1], "bottom", &bottom) &&
        right > left && bottom > top) {
      next_rect = {left, top, right, bottom};
      has_rect = true;
    }
  }

  std::lock_guard<std::mutex> lock(g_states_mutex);
  auto it = g_states.find(hwnd);
  if (it != g_states.end()) {
    WindowState* state = it->second;
    state->rect = next_rect;
    state->has_rect = has_rect;
    SyncChildSubclass(state);
    if (!has_rect) {
      ClearHover(state);
      ClearPress(state);
    }
  }

  napi_value undefined = nullptr;
  napi_get_undefined(env, &undefined);
  return undefined;
}

napi_value Detach(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1] = {};
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 1) {
    return nullptr;
  }

  HWND hwnd = nullptr;
  if (!ExtractHwnd(env, args[0], &hwnd)) {
    return nullptr;
  }

  WindowState* owned = nullptr;
  {
    std::lock_guard<std::mutex> lock(g_states_mutex);
    auto it = g_states.find(hwnd);
    if (it != g_states.end()) {
      owned = it->second;
      g_states.erase(it);
    }
  }
  if (owned != nullptr) {
    if (IsWindow(hwnd)) {
      RemoveWindowSubclass(hwnd, ParentSubclassProc, kParentSubclassId);
    }
    ReleaseState(owned);
  }

  napi_value undefined = nullptr;
  napi_get_undefined(env, &undefined);
  return undefined;
}

// Diagnostic helper: returns { clientScreenX, clientScreenY, clientWidth, clientHeight, dpi, zoomed }
// for verifying coordinate alignment in tests and diagnostics.
napi_value InspectWindow(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1] = {};
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 1) {
    return nullptr;
  }
  HWND hwnd = nullptr;
  if (!ExtractHwnd(env, args[0], &hwnd) || !IsWindow(hwnd)) {
    napi_value null_val = nullptr;
    napi_get_null(env, &null_val);
    return null_val;
  }
  RECT client = {};
  GetClientRect(hwnd, &client);
  POINT origin = {0, 0};
  ClientToScreen(hwnd, &origin);
  const UINT dpi = GetDpiForWindow(hwnd);
  const BOOL zoomed = IsZoomed(hwnd);

  napi_value out = nullptr;
  napi_create_object(env, &out);
  auto set_int = [&](const char* key, int64_t val) {
    napi_value v = nullptr;
    napi_create_int64(env, val, &v);
    napi_set_named_property(env, out, key, v);
  };
  set_int("clientScreenX", origin.x);
  set_int("clientScreenY", origin.y);
  set_int("clientWidth", client.right - client.left);
  set_int("clientHeight", client.bottom - client.top);
  set_int("dpi", static_cast<int64_t>(dpi));
  napi_value z = nullptr;
  napi_get_boolean(env, zoomed != FALSE, &z);
  napi_set_named_property(env, out, "zoomed", z);
  return out;
}

// Sends WM_NCHITTEST to the Chromium child HWND (if present) and the top-level
// HWND at screen coordinates (screenX, screenY), returning both hit-test codes
// and the translated client coordinates for verification.
napi_value ProbeHitTest(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3] = {};
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 3) {
    return nullptr;
  }
  HWND hwnd = nullptr;
  if (!ExtractHwnd(env, args[0], &hwnd) || !IsWindow(hwnd)) {
    napi_value null_val = nullptr;
    napi_get_null(env, &null_val);
    return null_val;
  }
  double sx = 0, sy = 0;
  napi_get_value_double(env, args[1], &sx);
  napi_get_value_double(env, args[2], &sy);
  const int ix = static_cast<int>(sx);
  const int iy = static_cast<int>(sy);
  const LPARAM lp = MAKELPARAM(ix, iy);

  HWND child = FindRenderWidgetChild(hwnd);
  const LRESULT child_hit = child ? SendMessageW(child, WM_NCHITTEST, 0, lp) : -999;
  const LRESULT parent_hit = SendMessageW(hwnd, WM_NCHITTEST, 0, lp);

  POINT pt = {ix, iy};
  ScreenToClient(hwnd, &pt);

  napi_value out = nullptr;
  napi_create_object(env, &out);
  auto set_int = [&](const char* key, int64_t val) {
    napi_value v = nullptr;
    napi_create_int64(env, val, &v);
    napi_set_named_property(env, out, key, v);
  };
  set_int("hasChild", child != nullptr ? 1 : 0);
  set_int("childHit", static_cast<int64_t>(child_hit));
  set_int("parentHit", static_cast<int64_t>(parent_hit));
  set_int("clientX", pt.x);
  set_int("clientY", pt.y);
  return out;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"attach", nullptr, Attach, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"setMaximizeRect", nullptr, SetMaximizeRect, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"detach", nullptr, Detach, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"inspectWindow", nullptr, InspectWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"probeHitTest", nullptr, ProbeHitTest, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  return exports;
}

} // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)

#else

napi_value Init(napi_env /*env*/, napi_value exports) {
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)

#endif
