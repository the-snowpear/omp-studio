// Count private resident pages, not private commit. Called from the metrics
// worker so a large working set does not occupy the Host control loop.
#include <node_api.h>
#include <windows.h>
#include <psapi.h>
#include <vector>

napi_value PrivateWorkingSet(napi_env env, napi_callback_info info) {
  napi_value arg;
  size_t count = 1;
  uint32_t pid;
  napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr);
  if (!count || napi_get_value_uint32(env, arg, &pid) != napi_ok) return nullptr;
  HANDLE process = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, FALSE, pid);
  if (!process) return nullptr;
  napi_value result = nullptr;
  std::vector<ULONG_PTR> buffer(8192);
  for (int attempt = 0; attempt < 4; ++attempt) {
    auto* pages = reinterpret_cast<PSAPI_WORKING_SET_INFORMATION*>(buffer.data());
    if (QueryWorkingSet(process, pages, static_cast<DWORD>(buffer.size() * sizeof(ULONG_PTR)))) {
      SIZE_T privatePages = 0;
      for (SIZE_T i = 0; i < pages->NumberOfEntries; ++i) {
        if (!pages->WorkingSetInfo[i].Shared) ++privatePages;
      }
      SYSTEM_INFO system{};
      GetSystemInfo(&system);
      napi_create_double(env, static_cast<double>(privatePages) * system.dwPageSize / 1024, &result);
      break;
    }
    if (GetLastError() != ERROR_BAD_LENGTH || pages->NumberOfEntries > 16 * 1024 * 1024) break;
    buffer.resize(pages->NumberOfEntries + 4096);
  }
  CloseHandle(process);
  return result;
}
