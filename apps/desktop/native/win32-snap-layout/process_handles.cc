// Pure Node-API, usable from the desktop daemon and from its worker threads.
// Handles are opaque externals owned by this environment, never PID-shaped JS numbers.
#include <node_api.h>
#include <windows.h>
#include <cstdio>

napi_value PrivateWorkingSet(napi_env env, napi_callback_info info);

namespace {
struct OwnedHandle {
  HANDLE value;
  ~OwnedHandle() { if (value) CloseHandle(value); }
};

napi_value Fail(napi_env env, const char* name) {
  const DWORD code = GetLastError();
  char reason[96];
  std::snprintf(reason, sizeof(reason), "%s failed (Win32 %lu)", name, code);
  napi_throw_error(env, nullptr, reason);
  return nullptr;
}

napi_value Wrap(napi_env env, HANDLE value) {
  auto* owner = new OwnedHandle{value};
  napi_value result;
  if (napi_create_external(env, owner, [](napi_env, void* data, void*) {
        delete static_cast<OwnedHandle*>(data);
      }, nullptr, &result) != napi_ok) {
    delete owner;
    napi_throw_error(env, nullptr, "Could not retain process handle");
    return nullptr;
  }
  return result;
}

OwnedHandle* Unwrap(napi_env env, napi_callback_info info, uint32_t* pid = nullptr) {
  napi_value args[2];
  size_t count = 2;
  void* data = nullptr;
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  if (!count || napi_get_value_external(env, args[0], &data) != napi_ok || !data ||
      (pid && (count < 2 || napi_get_value_uint32(env, args[1], pid) != napi_ok))) {
    napi_throw_type_error(env, nullptr, "Expected a process handle");
    return nullptr;
  }
  return static_cast<OwnedHandle*>(data);
}

napi_value CreateJob(napi_env env, napi_callback_info) {
  HANDLE job = CreateJobObjectW(nullptr, nullptr);
  if (!job) return Fail(env, "CreateJobObject");
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit{};
  limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limit, sizeof(limit))) {
    const auto result = Fail(env, "SetInformationJobObject");
    CloseHandle(job);
    return result;
  }
  return Wrap(env, job);
}

napi_value Assign(napi_env env, napi_callback_info info) {
  uint32_t pid;
  auto* job = Unwrap(env, info, &pid);
  if (!job) return nullptr;
  OwnedHandle child{OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, pid)};
  if (!child.value) return Fail(env, "OpenProcess");
  if (!AssignProcessToJobObject(job->value, child.value)) return Fail(env, "AssignProcessToJobObject");
  return nullptr;
}

napi_value Terminate(napi_env env, napi_callback_info info) {
  auto* job = Unwrap(env, info);
  if (job && !TerminateJobObject(job->value, 1)) return Fail(env, "TerminateJobObject");
  return nullptr;
}

napi_value Active(napi_env env, napi_callback_info info) {
  auto* job = Unwrap(env, info);
  if (!job) return nullptr;
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION stats{};
  if (!QueryInformationJobObject(job->value, JobObjectBasicAccountingInformation, &stats, sizeof(stats), nullptr))
    return Fail(env, "QueryInformationJobObject");
  napi_value result;
  napi_create_uint32(env, stats.ActiveProcesses, &result);
  return result;
}

napi_value Watch(napi_env env, napi_callback_info info) {
  napi_value arg;
  size_t count = 1;
  uint32_t pid;
  napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr);
  if (!count || napi_get_value_uint32(env, arg, &pid) != napi_ok || !pid) {
    napi_throw_type_error(env, nullptr, "Expected a process id");
    return nullptr;
  }
  HANDLE handle = OpenProcess(SYNCHRONIZE, FALSE, pid);
  if (!handle && GetLastError() != ERROR_INVALID_PARAMETER) return Fail(env, "OpenProcess");
  return Wrap(env, handle);
}

napi_value Alive(napi_env env, napi_callback_info info) {
  auto* process = Unwrap(env, info);
  if (!process) return nullptr;
  const DWORD state = process->value ? WaitForSingleObject(process->value, 0) : WAIT_OBJECT_0;
  if (state == WAIT_FAILED) return Fail(env, "WaitForSingleObject");
  napi_value result;
  napi_get_boolean(env, state == WAIT_TIMEOUT, &result);
  return result;
}

napi_value Close(napi_env env, napi_callback_info info) {
  auto* owner = Unwrap(env, info);
  if (owner && owner->value) {
    CloseHandle(owner->value);
    owner->value = nullptr;
  }
  return nullptr;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor methods[] = {
    {"createKillOnClose", nullptr, CreateJob, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"assign", nullptr, Assign, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"terminate", nullptr, Terminate, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"active", nullptr, Active, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"watch", nullptr, Watch, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"alive", nullptr, Alive, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"privateWorkingSet", nullptr, PrivateWorkingSet, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods);
  return exports;
}
}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
