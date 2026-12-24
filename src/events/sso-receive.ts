import { Subject } from 'rxjs'

const ssoReceive = new Subject<void>()

export const onSsoReceive = () => ssoReceive.asObservable()
export const emitSsoReceive = () => ssoReceive.next()
