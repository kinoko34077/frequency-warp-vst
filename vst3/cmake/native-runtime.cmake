# One link contract for the Rust static archive and all native C++ consumers.
function(fw_import_native_runtime target)
  if(NOT DEFINED FW_NATIVE_ARCHIVE OR NOT EXISTS "${FW_NATIVE_ARCHIVE}")
    message(FATAL_ERROR "Build fwengine-runtime release staticlib and set FW_NATIVE_ARCHIVE")
  endif()
  add_library(${target} STATIC IMPORTED GLOBAL)
  set_target_properties(${target} PROPERTIES IMPORTED_LOCATION "${FW_NATIVE_ARCHIVE}")
  if(WIN32)
    # Rust std's Windows address-wait functions are resolved by the SDK.
    # https://learn.microsoft.com/windows/win32/api/synchapi/nf-synchapi-waitonaddress
    target_link_libraries(${target} INTERFACE ws2_32 bcrypt userenv ntdll advapi32 synchronization)
  elseif(UNIX)
    target_link_libraries(${target} INTERFACE pthread dl m)
  endif()
endfunction()
